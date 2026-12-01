/**
 * Public directory seed. Idempotent.
 *
 *   npm run db:seed:discovery
 *
 * Creates the default sports (only when a name is missing) and 24
 * approved Lahore venues with one bookable court each, so
 * `GET /venues?type=all` can page, filter by sport, and filter by price.
 * Billing clock stays unset so the rows stay on the public list
 * without a plan. Re-running does not duplicate names.
 */
import { PrismaClient, VenueStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient();

const SPORTS = [
  'Football',
  'Futsal',
  'Cricket',
  'Padel',
  'Tennis',
  'Badminton',
  'Basketball',
  'Volleyball',
  'Hockey',
  'Squash',
] as const;

const PRICES = [1800, 2500, 3200, 4000, 5500, 7000, 9000, 12000];
const OWNER_EMAIL = 'discovery.seed@demo.areana.pk';
const VENUE_COUNT = 24;

function photos(seed: string, sport: string) {
  const images = [1, 2, 3, 4].map(
    (k) => `https://picsum.photos/seed/areana-${seed}-${k}/800/600`,
  );
  return {
    images,
    photos: images.map((url) => ({ url, sport })),
  };
}

async function main() {
  for (const [i, name] of SPORTS.entries()) {
    const existing = await prisma.sport.findFirst({
      where: { name: { equals: name, mode: 'insensitive' } },
    });
    if (!existing) {
      await prisma.sport.create({ data: { name, sortOrder: i, isActive: true } });
    }
  }

  const ownerRole = await prisma.role.findFirst({
    where: { name: 'owner', ownerId: null },
  });
  if (!ownerRole) {
    throw new Error('System owner role is missing. Run npm run db:seed first.');
  }

  let owner = await prisma.user.findUnique({ where: { email: OWNER_EMAIL } });
  if (!owner) {
    owner = await prisma.user.create({
      data: {
        email: OWNER_EMAIL,
        name: 'Discovery Seed',
        phone: '+92 300 5550199',
        passwordHash: await bcrypt.hash('DiscoverySeed#2026', 10),
        roleId: ownerRole.id,
        status: 'active',
        profileCompletedAt: new Date(),
      },
    });
  }

  let created = 0;
  for (let i = 0; i < VENUE_COUNT; i++) {
    const sport = SPORTS[i % SPORTS.length];
    const price = PRICES[i % PRICES.length];
    const name = `${sport} Court ${i + 1}`;
    const gallery = photos(`discovery-${i + 1}`, sport);
    let venue = await prisma.venue.findFirst({
      where: { ownerId: owner.id, name },
    });
    if (!venue) {
      venue = await prisma.venue.create({
        data: {
          ownerId: owner.id,
          name,
          address: `${12 + i} Sports Lane`,
          city: 'Lahore',
          phone: '+92 42 11100000',
          lat: 31.5204 + (i % 6) * 0.012,
          lng: 74.3587 + Math.floor(i / 6) * 0.012,
          sports: [sport],
          amenities: ['Parking', 'Floodlights', 'Changing Rooms'],
          images: gallery.images,
          photos: gallery.photos,
          rating: 3.6 + (i % 10) * 0.12,
          ratingCount: 4 + i,
          status: VenueStatus.approved,
          billingPaused: false,
          moderationStatus: 'none',
          createdAt: new Date(Date.now() - (VENUE_COUNT - i) * 3_600_000),
        },
      });
      created += 1;
    }
    const courtName = `${sport} 1`;
    const court = await prisma.court.findFirst({
      where: { venueId: venue.id, name: courtName },
    });
    if (!court) {
      await prisma.court.create({
        data: {
          venueId: venue.id,
          name: courtName,
          sport,
          size: sport === 'Football' ? '7v7' : '2v2',
          surface: i % 2 === 0 ? 'artificial_grass' : 'hard',
          indoor: i % 3 === 0,
          pricePerHour: price,
          isActive: true,
          status: 'approved',
        },
      });
    }
  }

  const live = await prisma.venue.count({
    where: {
      ownerId: owner.id,
      status: VenueStatus.approved,
      archivedAt: null,
      billingPaused: false,
    },
  });
  console.log(`Discovery seed ready. New venues: ${created}. Live for this owner: ${live}.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
