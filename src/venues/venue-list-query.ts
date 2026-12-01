/** Public venue directory query. `type=all` is the default scope. */
export const DEFAULT_VENUE_TYPE = 'all';

export const VENUE_LIST_SORTS = [
  'rating',
  'price_asc',
  'price_desc',
  'name',
  'distance',
  'newest',
] as const;

export type VenueListSort = (typeof VENUE_LIST_SORTS)[number];

export type GeoBox = {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
};

/**
 * Sport narrow for the public list.
 * An explicit `sport` wins. Otherwise `type` is a sport name.
 * Missing type, blank type, and `all` mean every sport.
 */
export function listingSport(sport?: string, type?: string): string | undefined {
  const explicit = sport?.trim();
  if (explicit) return explicit;
  const scope = (type ?? '').trim();
  if (!scope || scope.toLowerCase() === DEFAULT_VENUE_TYPE) return undefined;
  return scope;
}

/** Comma-separated names, trimmed, de-duplicated, capped. */
export function splitCsv(raw?: string, max = 12): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const name = part.trim();
    if (!name || name.length > 40) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Sports for the public list. A `sports` list wins.
 * Otherwise one `sport`, otherwise `type` when it is not `all`.
 */
export function listingSports(sport?: string, sports?: string, type?: string): string[] {
  const many = splitCsv(sports, 10);
  if (many.length) return many;
  const one = listingSport(sport, type);
  return one ? [one] : [];
}

/** Hourly rate window. A venue with no rate is excluded once a bound is set. */
export function withinBudget(
  fromPrice: number | null,
  min?: number,
  max?: number,
): boolean {
  if (min == null && max == null) return true;
  if (fromPrice == null || Number.isNaN(fromPrice)) return false;
  if (min != null && fromPrice < min) return false;
  if (max != null && fromPrice > max) return false;
  return true;
}

/** Inclusive km window. Venues without coordinates drop out of a radius query. */
export function withinRadius(distanceKm: number | null, radiusKm?: number): boolean {
  if (radiusKm == null) return true;
  if (distanceKm == null || Number.isNaN(distanceKm)) return false;
  return distanceKm <= radiusKm;
}

/**
 * Build a map viewport. All four edges must be present together.
 * Returns null when none are set; throws via `invalid` when the set is partial
 * or inverted so the service can map that to 400.
 */
export function listingBox(input: {
  minLat?: number;
  maxLat?: number;
  minLng?: number;
  maxLng?: number;
}): GeoBox | 'partial' | 'inverted' | undefined {
  const { minLat, maxLat, minLng, maxLng } = input;
  const present = [minLat, maxLat, minLng, maxLng].filter((v) => v != null).length;
  if (present === 0) return undefined;
  if (present !== 4) return 'partial';
  if (minLat! > maxLat! || minLng! > maxLng!) return 'inverted';
  return { minLat: minLat!, maxLat: maxLat!, minLng: minLng!, maxLng: maxLng! };
}

export function inBoundingBox(
  lat: number | null | undefined,
  lng: number | null | undefined,
  box?: GeoBox,
): boolean {
  if (!box) return true;
  if (lat == null || lng == null || Number.isNaN(lat) || Number.isNaN(lng)) {
    return false;
  }
  return lat >= box.minLat && lat <= box.maxLat && lng >= box.minLng && lng <= box.maxLng;
}
