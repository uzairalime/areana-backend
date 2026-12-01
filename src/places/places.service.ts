import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  mapAutocompletePredictions,
  mapNewAutocomplete,
  mapNewPlaceDetails,
  mapPlaceDetails,
  type AddressComponent,
  type MappedPlace,
  type NewPlaceDetails,
  type NewPlacePrediction,
} from './places-query';

const LEGACY = 'https://maps.googleapis.com/maps/api';
const PLACES_NEW = 'https://places.googleapis.com/v1';
const TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 64;
const AUTOCOMPLETE_MASK =
  'suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat';
const DETAILS_MASK =
  'id,displayName,formattedAddress,location,addressComponents';
const NEARBY_MASK =
  'places.id,places.displayName,places.formattedAddress,places.location,places.addressComponents';

type JsonMap = Record<string, unknown>;
type FetchLike = (
  url: string | URL,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

type CacheEntry = { at: number; items: MappedPlace[] };

@Injectable()
export class PlacesService {
  private fetchImpl: FetchLike = fetch as FetchLike;
  private cache = new Map<string, CacheEntry>();

  constructor(private config: ConfigService) {}

  /** Test-only HTTP stub. Nest must not inject a second constructor arg. */
  withFetch(fetchImpl: FetchLike) {
    this.fetchImpl = fetchImpl;
    return this;
  }

  async autocomplete(q: string, session?: string): Promise<MappedPlace[]> {
    const query = q.trim();
    if (query.length < 2) return [];
    const key = this.requireKey();
    const cached = this.cacheGet(query.toLowerCase());
    if (cached) return cached;
    const token = session?.trim() || undefined;

    try {
      const body = await this.postJson(`${PLACES_NEW}/places:autocomplete`, {
        key,
        fieldMask: AUTOCOMPLETE_MASK,
        json: {
          input: query,
          languageCode: 'en',
          includedRegionCodes: ['pk'],
          ...(token ? { sessionToken: token } : {}),
        },
      });
      const items = mapNewAutocomplete(
        body.suggestions as Array<{ placePrediction?: NewPlacePrediction }> | undefined,
      );
      this.cacheSet(query.toLowerCase(), items);
      return items;
    } catch (error) {
      if (!this.canFallback(error)) throw error;
    }

    const data = await this.getJson(`${LEGACY}/place/autocomplete/json`, {
      input: query,
      key,
      language: 'en',
      components: 'country:pk',
      ...(token ? { sessiontoken: token } : {}),
    });
    if (data.status === 'ZERO_RESULTS') {
      this.cacheSet(query.toLowerCase(), []);
      return [];
    }
    this.assertGoogleOk(data.status, data.error_message);
    const items = mapAutocompletePredictions(data.predictions);
    this.cacheSet(query.toLowerCase(), items);
    return items;
  }

  async details(placeId: string, session?: string): Promise<MappedPlace> {
    const id = placeIdFromInput(placeId);
    if (!id) throw new BadRequestException('placeId is required');
    const key = this.requireKey();
    const token = session?.trim() || undefined;

    try {
      const body = await this.getNewJson(`${PLACES_NEW}/places/${encodeURIComponent(id)}`, {
        key,
        fieldMask: DETAILS_MASK,
        query: {
          languageCode: 'en',
          ...(token ? { sessionToken: token } : {}),
        },
      });
      const mapped = mapNewPlaceDetails(body as NewPlaceDetails);
      if (!mapped) throw new ServiceUnavailableException('That place has no coordinates');
      return mapped;
    } catch (error) {
      if (!this.canFallback(error)) throw error;
    }

    const data = await this.getJson(`${LEGACY}/place/details/json`, {
      place_id: id,
      key,
      language: 'en',
      fields: 'place_id,name,formatted_address,geometry,address_components',
      ...(token ? { sessiontoken: token } : {}),
    });
    this.assertGoogleOk(data.status, data.error_message);
    const mapped = mapPlaceDetails(data.result ?? {});
    if (!mapped) throw new ServiceUnavailableException('That place has no coordinates');
    return mapped;
  }

  async reverse(lat: number, lng: number): Promise<MappedPlace> {
    const key = this.requireKey();
    try {
      const data = await this.getJson(`${LEGACY}/geocode/json`, {
        latlng: `${lat},${lng}`,
        key,
        language: 'en',
        result_type:
          'sublocality|neighborhood|locality|administrative_area_level_2',
      });
      if (data.status !== 'REQUEST_DENIED' && data.status !== 'OVER_QUERY_LIMIT') {
        return this.mapGeocode(data, lat, lng);
      }
    } catch (error) {
      if (!this.canFallback(error)) throw error;
    }

    const nearby = await this.postJson(`${PLACES_NEW}/places:searchNearby`, {
      key,
      fieldMask: NEARBY_MASK,
      json: {
        maxResultCount: 1,
        rankPreference: 'DISTANCE',
        languageCode: 'en',
        locationRestriction: {
          circle: {
            center: { latitude: lat, longitude: lng },
            radius: 150,
          },
        },
      },
    });
    const first = Array.isArray(nearby.places) ? (nearby.places[0] as NewPlaceDetails) : undefined;
    const mapped = first ? mapNewPlaceDetails(first) : null;
    if (mapped) return { ...mapped, lat, lng };
    return {
      id: `geo:${lat},${lng}`,
      primaryText: 'Current location',
      secondaryText: '',
      label: 'Current location',
      lat,
      lng,
    };
  }

  private mapGeocode(
    data: {
      status?: string;
      error_message?: string;
      results?: unknown[];
    },
    lat: number,
    lng: number,
  ): MappedPlace {
    if (data.status === 'ZERO_RESULTS') {
      return {
        id: `geo:${lat},${lng}`,
        primaryText: 'Current location',
        secondaryText: '',
        label: 'Current location',
        lat,
        lng,
      };
    }
    this.assertGoogleOk(data.status, data.error_message);
    const result = (data.results ?? [])[0] as
      | {
          place_id?: string;
          formatted_address?: string;
          address_components?: AddressComponent[];
          geometry?: { location?: { lat?: number; lng?: number } };
        }
      | undefined;
    const mapped = mapPlaceDetails({
      place_id: result?.place_id,
      name: '',
      formatted_address: result?.formatted_address,
      address_components: result?.address_components,
      geometry: {
        location: {
          lat: result?.geometry?.location?.lat ?? lat,
          lng: result?.geometry?.location?.lng ?? lng,
        },
      },
    });
    if (!mapped) {
      return {
        id: result?.place_id || `geo:${lat},${lng}`,
        primaryText: 'Current location',
        secondaryText: result?.formatted_address ?? '',
        label: 'Current location',
        lat,
        lng,
      };
    }
    return { ...mapped, lat, lng };
  }

  private apiKey(): string {
    return (
      this.config.get<string>('googlePlacesKey') ||
      process.env.GOOGLE_PLACES_API_KEY ||
      ''
    ).trim();
  }

  private requireKey(): string {
    const key = this.apiKey();
    if (!key) {
      throw new ServiceUnavailableException('Places search is not configured');
    }
    return key;
  }

  private assertGoogleOk(status: string | undefined, error?: string) {
    if (status === 'OK' || status === 'ZERO_RESULTS') return;
    throw new ServiceUnavailableException(error || 'Places lookup failed');
  }

  private canFallback(error: unknown): boolean {
    if (error instanceof ServiceUnavailableException) return true;
    return false;
  }

  private cacheGet(key: string): MappedPlace[] | null {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.at > CACHE_TTL_MS) {
      this.cache.delete(key);
      return null;
    }
    return hit.items;
  }

  private cacheSet(key: string, items: MappedPlace[]) {
    if (this.cache.size >= CACHE_MAX) {
      const first = this.cache.keys().next().value;
      if (first !== undefined) this.cache.delete(first);
    }
    this.cache.set(key, { at: Date.now(), items });
  }

  private async getJson(
    url: string,
    params: Record<string, string>,
  ): Promise<{
    status?: string;
    error_message?: string;
    predictions?: Parameters<typeof mapAutocompletePredictions>[0];
    result?: Parameters<typeof mapPlaceDetails>[0];
    results?: unknown[];
  }> {
    const target = new URL(url);
    for (const [name, value] of Object.entries(params)) {
      target.searchParams.set(name, value);
    }
    const body = await this.send(target);
    return body as never;
  }

  private async getNewJson(
    url: string,
    opts: { key: string; fieldMask: string; query?: Record<string, string> },
  ): Promise<JsonMap> {
    const target = new URL(url);
    for (const [name, value] of Object.entries(opts.query ?? {})) {
      target.searchParams.set(name, value);
    }
    return this.send(target, {
      method: 'GET',
      headers: {
        'X-Goog-Api-Key': opts.key,
        'X-Goog-FieldMask': opts.fieldMask,
      },
    });
  }

  private async postJson(
    url: string,
    opts: { key: string; fieldMask: string; json: unknown },
  ): Promise<JsonMap> {
    return this.send(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': opts.key,
        'X-Goog-FieldMask': opts.fieldMask,
      },
      body: JSON.stringify(opts.json),
    });
  }

  private async send(
    url: string | URL,
    init?: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    },
  ): Promise<JsonMap> {
    let response: { ok: boolean; status: number; json: () => Promise<unknown> };
    try {
      response = await this.fetchImpl(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ServiceUnavailableException(
        'Could not reach Places search. Please try again.',
      );
    }
    const body = (await response.json().catch(() => ({}))) as JsonMap;
    const googleError = googleErrorMessage(body);
    if (!response.ok || googleError) {
      throw new ServiceUnavailableException(googleError || 'Places lookup failed');
    }
    return body && typeof body === 'object' ? body : {};
  }
}

function placeIdFromInput(placeId: string): string {
  const raw = placeId.trim();
  return raw.startsWith('places/') ? raw.slice('places/'.length) : raw;
}

function googleErrorMessage(body: JsonMap): string | null {
  const nested = body.error;
  if (nested && typeof nested === 'object') {
    const message = (nested as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  if (typeof body.error_message === 'string' && body.error_message.trim()) {
    return body.error_message.trim();
  }
  const status = typeof body.status === 'string' ? body.status : '';
  if (status && status !== 'OK' && status !== 'ZERO_RESULTS') {
    return status;
  }
  return null;
}
