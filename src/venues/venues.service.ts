import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, UserStatus, VenueStatus } from '@prisma/client';
import { PrismaService } from '../common/prisma';
import { offsetPageFromDb, pageLimit } from '../common/pagination';
import { haversineKm, roundKm } from '../common/distance';
import { QueryVenuesDto } from './dto';
import { PlansService } from '../plans/plans.service';
import {
  VENUE_LIST_SORTS,
  listingBox,
  listingSports,
  splitCsv,
  withinBudget,
  withinRadius,
} from './venue-list-query';

@Injectable()
export class VenuesService {
  constructor(
    private prisma: PrismaService,
    private plans: PlansService,
  ) {}

  // ------------------------------------------------------------ reports
  /**
   * A signed-in player reports an arena (fake listing, closed, misconduct…).
   * One OPEN report per player per arena — a second attempt while one is
   * still open returns a 409 so the queue stays clean.
   */
  async reportVenue(
    userId: string,
    venueId: string,
    body: { category: string; details?: string },
  ) {
    const venue = await this.prisma.venue.findUnique({
      where: { id: venueId },
      select: { id: true, ownerId: true },
    });
    if (!venue) throw new NotFoundException('Venue not found');
    if (venue.ownerId === userId) {
      throw new BadRequestException('You cannot report your own arena.');
    }
    // Outstanding means open OR reviewed: a report under investigation
    // still blocks a duplicate, and counts in the outstanding queue.
    const existing = await this.prisma.venueReport.findFirst({
      where: { venueId, userId, status: { in: ['open', 'reviewed'] } },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(
        'You already have an open report for this arena — our team is reviewing it.',
      );
    }
    // Anti-spam: a report the team already closed less than 30 days ago
    // can't be re-filed for the same arena, and one player can hold at
    // most 10 open reports across all arenas.
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000);
    const recentlyClosed = await this.prisma.venueReport.findFirst({
      where: {
        venueId,
        userId,
        status: { in: ['actioned', 'dismissed'] },
        resolvedAt: { gte: thirtyDaysAgo },
      },
      select: { id: true },
    });
    if (recentlyClosed) {
      throw new ConflictException(
        'You reported this arena recently and our team has already reviewed it.',
      );
    }
    if (
      body.category === 'other' &&
      (!body.details || body.details.trim().length < 10)
    ) {
      throw new BadRequestException(
        'For an "Other" report, please add a few details (at least 10 characters) so our team can act on it.',
      );
    }
    // Round 5, P5-S58: the cap counts status IN ('open','reviewed')
    // — matching the duplicate rule above, so a pile of reports
    // under investigation counts — and the cap-check is serialized
    // with the create in one transaction (user-row lock), so
    // parallel reports at 9 cannot both pass and overshoot to 11.
    // openKey remains the race guard for the per-venue duplicate.
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        const outstandingCount = await tx.venueReport.count({
          where: { userId, status: { in: ['open', 'reviewed'] } },
        });
        if (outstandingCount >= 10) {
          throw new ConflictException(
            'You have too many open reports right now — please wait for our team to review them.',
          );
        }
        return tx.venueReport.create({
          data: {
            venueId,
            userId,
            category: body.category,
            details: body.details?.trim() || null,
            openKey: `${venueId}:${userId}`,
          },
        });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(
          'You already have an open report for this arena — our team is reviewing it.',
        );
      }
      throw e;
    }
  }

  /** The player's own latest report for this arena (any status), if any. */
  async myVenueReport(userId: string, venueId: string) {
    return this.prisma.venueReport.findFirst({
      where: { venueId, userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, category: true, status: true, createdAt: true },
    });
  }

  // ------------------------------------------------------------ tracking
  /**
   * Record a listing view / click / court view. Deduplicated to one per
   * identity per venue (or court) per Asia/Karachi day by the unique
   * dedupeKey — repeat beacons the same day are no-ops. The venue's own
   * owner never counts. Guests count via their visitor id.
   */
  async recordEvent(
    venueId: string,
    body: { type?: string; courtId?: string; visitorId?: string },
    user?: { id: string },
    ip?: string,
  ) {
    const type = body?.type ?? '';
    if (!['view', 'click', 'court_view'].includes(type)) {
      return { recorded: false };
    }
    const venue = await this.prisma.venue.findUnique({
      where: { id: venueId },
      select: { id: true, ownerId: true },
    });
    if (!venue) return { recorded: false };
    if (user && user.id === venue.ownerId) return { recorded: false };
    let courtId: string | null = null;
    if (type === 'court_view') {
      if (!body.courtId) return { recorded: false };
      const court = await this.prisma.court.findFirst({
        where: { id: body.courtId, venueId },
        select: { id: true },
      });
      if (!court) return { recorded: false };
      courtId = court.id;
    }
    const dayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi',
    }).format(new Date());
    const identity = user
      ? user.id
      : body.visitorId
        ? `g:${String(body.visitorId).slice(0, 64)}`
        : `ip:${ip ?? 'unknown'}`;
    const dedupeKey = `${venueId}|${courtId ?? ''}|${type}|${identity}|${dayStr}`;
    await this.prisma.venueEvent.upsert({
      where: { dedupeKey },
      create: {
        venueId,
        courtId,
        type,
        identity,
        userId: user?.id ?? null,
        day: new Date(`${dayStr}T00:00:00.000Z`),
        dedupeKey,
      },
      update: {},
    });
    return { recorded: true };
  }

  // Public listing — only approved venues are visible to players.
  async list(query: QueryVenuesDto) {
    const { q, city, sport, surface, sort, lat, lng, minPrice, maxPrice, radiusKm } = query;
    const box = listingBox({
      minLat: query.minLat,
      maxLat: query.maxLat,
      minLng: query.minLng,
      maxLng: query.maxLng,
    });
    if (box === 'partial') {
      throw new BadRequestException('minLat, maxLat, minLng and maxLng must be sent together');
    }
    if (box === 'inverted') {
      throw new BadRequestException('Bounding box is inverted');
    }
    const page = query.page && query.page >= 1 ? Math.floor(query.page) : 1;
    const limit = pageLimit(query.limit, 20);
    const sportNames = listingSports(sport, query.sports, query.type);
    const amenityNames = splitCsv(query.amenities);
    // An unknown sort must not silently become rating (Round 4
    // trivial): the DTO documents the values, and this guard
    // holds even for callers that bypass DTO validation.
    if (sort !== undefined && !(VENUE_LIST_SORTS as readonly string[]).includes(sort)) {
      throw new BadRequestException(
        `Unknown sort: ${sort} — expected ${VENUE_LIST_SORTS.join(', ')}`,
      );
    }
    if (minPrice != null && maxPrice != null && minPrice > maxPrice) {
      throw new BadRequestException('minPrice cannot be greater than maxPrice');
    }
    // Distance sort needs a reference point, and a lone lat or lng is
    // a client bug — fail fast instead of sorting by a half point.
    if ((lat === undefined) !== (lng === undefined)) {
      throw new BadRequestException('lat and lng must be provided together');
    }
    if (sort === 'distance' && (lat === undefined || lng === undefined)) {
      throw new BadRequestException('Distance sort needs lat and lng');
    }
    if (radiusKm != null && (lat === undefined || lng === undefined)) {
      throw new BadRequestException('radiusKm needs lat and lng');
    }
    // A suspended owner's venues are paused: hidden from players and
    // unbookable until the owner is reactivated (no state to unwind —
    // the owner's status is the single switch).
    const where: Prisma.VenueWhereInput = {
      status: VenueStatus.approved,
      archivedAt: null,
      billingPaused: false,
      moderationStatus: 'none',
      owner: { status: UserStatus.active },
    };
    if (city) where.city = { equals: city, mode: 'insensitive' };
    if (box) {
      where.lat = { gte: box.minLat, lte: box.maxLat };
      where.lng = { gte: box.minLng, lte: box.maxLng };
    }
    // An arena is only listed while it has at least one BOOKABLE court
    // (active + approved) — an arena whose courts are all off or awaiting
    // approval is a dead end for players, so it leaves discovery until a
    // court comes back. Sport/surface filters narrow that same court set.
    const courtSome: Prisma.CourtWhereInput = { isActive: true, status: 'approved' };
    if (sportNames.length === 1) {
      courtSome.sport = { equals: sportNames[0], mode: 'insensitive' };
    } else if (sportNames.length > 1) {
      courtSome.OR = sportNames.map((name) => ({
        sport: { equals: name, mode: 'insensitive' },
      }));
    }
    if (amenityNames.length) where.amenities = { hasEvery: amenityNames };
    if (surface) courtSome.surface = { equals: surface, mode: 'insensitive' };
    where.courts = { some: courtSome };
    if (q) {
      where.OR = [
        { name: { contains: q, mode: 'insensitive' } },
        { address: { contains: q, mode: 'insensitive' } },
      ];
    }

    // Price sorts need the computed fromPrice, and distance sort needs
    // the computed distanceKm, so both page in memory over the (bounded)
    // matching set; the rest page in the database.
    const priceSort = sort === 'price_asc' || sort === 'price_desc';
    const distanceSort = sort === 'distance';
    const priceWindow = minPrice != null || maxPrice != null;
    // fromPrice is computed, so a budget filter pages in memory with
    // the same cap as price sort. Totals below use the filtered length.
    const radiusFilter = radiusKm != null;
    const memorySort = priceSort || distanceSort || priceWindow || radiusFilter;
    const orderBy: Prisma.VenueOrderByWithRelationInput =
      sort === 'name'
        ? { name: 'asc' }
        : sort === 'newest'
          ? { createdAt: 'desc' }
          : { rating: 'desc' };

    // featured_placement, enforced at last (N-9): a venue is featured
    // when its own plan carries the feature, or when it rides the
    // default plan and the default carries it. Featured venues sort
    // first, then the requested sort applies within each partition.
    // Plans are a tiny table, so the feature set is resolved in JS
    // (features is a Json array, not a scalar array column).
    const allPlans = await this.prisma.plan.findMany({
      select: { id: true, features: true, isDefault: true },
    });
    const hasFeatured = (f: Prisma.JsonValue) =>
      Array.isArray(f) && (f as unknown[]).includes('featured_placement');
    const featuredIds = new Set(
      allPlans.filter((p) => hasFeatured(p.features)).map((p) => p.id),
    );
    const defaultFeatured = allPlans.some((p) => p.isDefault && hasFeatured(p.features));
    const isFeatured = (planId: string | null) =>
      planId ? featuredIds.has(planId) : defaultFeatured;
    // Combined with the base `where` via AND (never spread: the q
    // search already uses where.OR, and the featured clause uses OR
    // too when the default plan is featured).
    const featuredWhere: Prisma.VenueWhereInput = defaultFeatured
      ? { OR: [{ planId: { in: [...featuredIds] } }, { planId: null }] }
      : { planId: { in: [...featuredIds] } };
    const nonFeaturedWhere: Prisma.VenueWhereInput = defaultFeatured
      ? { AND: [{ planId: { notIn: [...featuredIds] } }, { planId: { not: null } }] }
      : { OR: [{ planId: null }, { planId: { notIn: [...featuredIds] } }] };

    // Live-overdue check: the materialized billingPaused flag only
    // flips on the nightly sweep, so an arena whose grace ended since
    // the last sweep would still list until then. Exclude venues whose
    // COMPUTED billing status is overdue — the same live check
    // getActiveCourt applies to single courts. Totals stay exact
    // because the filter lands in `where` before any paging.
    const candidates = await this.prisma.venue.findMany({
      where,
      select: {
        id: true,
        billingStartAt: true,
        billingPaidUntil: true,
        freeUntilOverride: true,
        billingPeriodStart: true,
        billingPeriodEnd: true,
        billingPeriodPrice: true,
        planId: true,
        billingPaused: true,
      },
    });
    const liveIds: string[] = [];
    for (const c of candidates) {
      const summary = await this.plans.billingSummary(c as any);
      if (summary.status !== 'overdue') liveIds.push(c.id);
    }
    where.id = { in: liveIds };

    const findArgs: Prisma.VenueFindManyArgs = {
      where,
      include: {
        _count: { select: { courts: true } },
        badges: { include: { badge: true }, orderBy: { badge: { tier: 'desc' } } },
        courts: {
          where: { isActive: true, status: 'approved' },
          select: {
            sport: true,
            pricePerHour: true,
            priceWindows: { select: { pricePerHour: true } },
          },
        },
      },
      orderBy,
      ...(memorySort
        ? { take: 500 }
        : { skip: (page - 1) * limit, take: limit }),
    };
    const [total, data] = memorySort
      ? await Promise.all([
          this.prisma.venue.count({ where }),
          this.prisma.venue.findMany(findArgs),
        ])
      : await (async () => {
          // DB-paged sorts can't express "featured first" in one
          // orderBy, so the page is assembled from the two partitions:
          // featured rows first, then the remainder. Totals stay
          // exact, and the requested sort holds within each partition.
          const featuredTotal = await this.prisma.venue.count({
            where: { AND: [where, featuredWhere] },
          });
          const offset = (page - 1) * limit;
          const featuredPage = await this.prisma.venue.findMany({
            ...findArgs,
            where: { AND: [where, featuredWhere] },
            skip: offset,
            take: limit,
          });
          const restTake = limit - featuredPage.length;
          const restPage =
            restTake > 0
              ? await this.prisma.venue.findMany({
                  ...findArgs,
                  where: { AND: [where, nonFeaturedWhere] },
                  skip: Math.max(0, offset - featuredTotal),
                  take: restTake,
                })
              : [];
          return [
            await this.prisma.venue.count({ where }),
            [...featuredPage, ...restPage],
          ] as const;
        })();
    // fromPrice = the cheapest hour a player could actually pay at this
    // venue: the minimum over active courts of (base rate, any special
    // price-window rate). Courts are stripped from the payload afterwards.
    const shaped = data.map((v: any) => {
      const rates: number[] = [];
      for (const c of v.courts ?? []) {
        rates.push(Number(c.pricePerHour));
        for (const w of c.priceWindows ?? []) rates.push(Number(w.pricePerHour));
      }
      const { courts: _courts, ...rest } = v;
      // Sports shown to players always reflect the actual active courts
      // (venue.sports heals at read time even before owners edit).
      const courtSports = [...new Set((v.courts ?? []).map((c: any) => c.sport).filter(Boolean))];
      const distanceKm =
        lat !== undefined && lng !== undefined
          ? (() => {
              const d = haversineKm(lat, lng, rest.lat, rest.lng);
              return d === null ? null : roundKm(d);
            })()
          : null;
      return {
        ...rest,
        sports: courtSports.length ? courtSports : rest.sports,
        fromPrice: rates.length ? Math.min(...rates) : null,
        distanceKm,
      };
    });
    const rows = shaped.filter(
      (row: { fromPrice: number | null; distanceKm: number | null }) =>
        withinBudget(row.fromPrice, minPrice, maxPrice) &&
        withinRadius(row.distanceKm, radiusKm),
    );
    const memoryPaged = priceSort || distanceSort || priceWindow || radiusFilter;
    const rankedTotal = memoryPaged ? rows.length : total;
    if (priceSort) {
      const dir = sort === 'price_asc' ? 1 : -1;
      rows.sort((a: any, b: any) => {
        // Featured first, then the price direction.
        const fa = isFeatured(a.planId ?? null) ? 0 : 1;
        const fb = isFeatured(b.planId ?? null) ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return (
          ((a.fromPrice ?? Number.MAX_SAFE_INTEGER) -
            (b.fromPrice ?? Number.MAX_SAFE_INTEGER)) *
          dir
        );
      });
      return offsetPageFromDb(
        rows.slice((page - 1) * limit, page * limit),
        rankedTotal,
        page,
        limit,
      );
    }
    if (distanceSort) {
      // Nearest first, pure distance order — unlike price sort, featured
      // does NOT float first here: the whole point of this sort is
      // proximity. Venues without coordinates sort last, never first.
      rows.sort(
        (a: any, b: any) =>
          (a.distanceKm ?? Number.MAX_SAFE_INTEGER) -
          (b.distanceKm ?? Number.MAX_SAFE_INTEGER),
      );
      return offsetPageFromDb(
        rows.slice((page - 1) * limit, page * limit),
        rankedTotal,
        page,
        limit,
      );
    }
    if (memoryPaged) {
      // Stable: featured floats first, the query order holds inside each group.
      rows.sort((a: any, b: any) => {
        const fa = isFeatured(a.planId ?? null) ? 0 : 1;
        const fb = isFeatured(b.planId ?? null) ? 0 : 1;
        return fa - fb;
      });
      return offsetPageFromDb(
        rows.slice((page - 1) * limit, page * limit),
        rankedTotal,
        page,
        limit,
      );
    }
    return offsetPageFromDb(rows, total, page, limit);
  }

  /** Distinct court surfaces across approved venues (for the filter dock). */
  async surfaces(): Promise<string[]> {
    const rows = await this.prisma.court.findMany({
      where: {
        isActive: true,
        surface: { not: null },
        venue: { status: VenueStatus.approved, archivedAt: null, billingPaused: false, moderationStatus: 'none', owner: { status: UserStatus.active } },
      },
      select: { surface: true },
      distinct: ['surface'],
    });
    return rows
      .map((r) => r.surface)
      .filter((x): x is string => !!x && x.trim().length > 0)
      .sort((a, b) => a.localeCompare(b));
  }

  /** Distinct cities with at least one approved venue, A-Z. */
  async cities(): Promise<string[]> {
    // Same live-venue predicate as getById/getActiveCourt — a city
    // whose only arenas are archived, moderated, billing-paused, or
    // past their grace period (but not yet swept) must not be offered
    // as a bookable destination.
    const rows = await this.prisma.venue.findMany({
      where: {
        status: VenueStatus.approved,
        archivedAt: null,
        billingPaused: false,
        moderationStatus: 'none',
        owner: { status: UserStatus.active },
      },
    });
    const cities = new Set<string>();
    for (const v of rows) {
      const summary = await this.plans.billingSummary(v);
      if (summary.status === 'overdue') continue;
      cities.add(v.city);
    }
    return [...cities].sort((a, b) => a.localeCompare(b));
  }

  async getById(id: string) {
    const venue = await this.prisma.venue.findFirst({
      where: { id, status: VenueStatus.approved, archivedAt: null, billingPaused: false, moderationStatus: 'none', owner: { status: UserStatus.active } },
      include: {
        courts: { where: { isActive: true, status: 'approved' }, orderBy: { pricePerHour: 'asc' } },
        badges: { include: { badge: true }, orderBy: { badge: { tier: 'desc' } } },
      },
    });
    if (!venue) throw new NotFoundException('Venue not found');
    const courtSports = [
      ...new Set((venue.courts ?? []).map((c: any) => c.sport).filter(Boolean)),
    ];
    return courtSports.length ? { ...venue, sports: courtSports } : venue;
  }
}
