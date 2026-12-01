export type AddressComponent = {
  long_name?: string;
  short_name?: string;
  types?: string[];
};

export type AutocompletePrediction = {
  place_id?: string;
  description?: string;
  structured_formatting?: {
    main_text?: string;
    secondary_text?: string;
  };
};

export type MappedPlace = {
  id: string;
  primaryText: string;
  secondaryText: string;
  label: string;
  lat?: number;
  lng?: number;
};

function component(parts: AddressComponent[], type: string): string {
  const hit = parts.find((part) => (part.types ?? []).includes(type));
  return (hit?.long_name ?? '').trim();
}

/** Area + city for the Explore search field. Never returns "Nearby". */
export function formatLocationLabel(
  parts: AddressComponent[] | undefined,
  fallback: string,
): string {
  const list = parts ?? [];
  const area =
    component(list, 'sublocality_level_1') ||
    component(list, 'neighborhood') ||
    component(list, 'sublocality') ||
    component(list, 'sublocality_level_2');
  const city =
    component(list, 'locality') ||
    component(list, 'administrative_area_level_2') ||
    component(list, 'postal_town');
  if (area && city && area.toLowerCase() !== city.toLowerCase()) {
    return `${area}, ${city}`;
  }
  return city || area || fallback.trim();
}

export function mapAutocompletePredictions(
  predictions: AutocompletePrediction[] | undefined,
): MappedPlace[] {
  const out: MappedPlace[] = [];
  for (const prediction of predictions ?? []) {
    const id = (prediction.place_id ?? '').trim();
    if (!id) continue;
    const primary =
      (prediction.structured_formatting?.main_text ?? '').trim() ||
      (prediction.description ?? '').split(',')[0]?.trim() ||
      '';
    if (!primary) continue;
    const secondary = (prediction.structured_formatting?.secondary_text ?? '').trim();
    out.push({
      id,
      primaryText: primary,
      secondaryText: secondary,
      label: secondary ? `${primary}, ${secondary.split(',')[0]!.trim()}` : primary,
    });
  }
  return out;
}

export type NewPlacePrediction = {
  placeId?: string;
  place?: string;
  text?: { text?: string };
  structuredFormat?: {
    mainText?: { text?: string };
    secondaryText?: { text?: string };
  };
};

export type NewPlaceDetails = {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  addressComponents?: Array<{
    longText?: string;
    shortText?: string;
    types?: string[];
  }>;
};

function placeIdFromNew(placeId?: string, place?: string): string {
  const raw = (placeId ?? place ?? '').trim();
  return raw.startsWith('places/') ? raw.slice('places/'.length) : raw;
}

/** Places API (New) autocomplete → the same MappedPlace list as legacy. */
export function mapNewAutocomplete(
  suggestions:
    | Array<{ placePrediction?: NewPlacePrediction }>
    | undefined,
): MappedPlace[] {
  return mapAutocompletePredictions(
    (suggestions ?? []).map((suggestion) => {
      const prediction = suggestion.placePrediction ?? {};
      return {
        place_id: placeIdFromNew(prediction.placeId, prediction.place),
        description: prediction.text?.text,
        structured_formatting: {
          main_text: prediction.structuredFormat?.mainText?.text,
          secondary_text: prediction.structuredFormat?.secondaryText?.text,
        },
      };
    }),
  );
}

export function mapNewPlaceDetails(body: NewPlaceDetails): MappedPlace | null {
  return mapPlaceDetails({
    place_id: placeIdFromNew(body.id),
    name: body.displayName?.text,
    formatted_address: body.formattedAddress,
    address_components: (body.addressComponents ?? []).map((part) => ({
      long_name: part.longText,
      short_name: part.shortText,
      types: part.types,
    })),
    geometry: {
      location: {
        lat: body.location?.latitude,
        lng: body.location?.longitude,
      },
    },
  });
}

export function mapPlaceDetails(body: {
  place_id?: string;
  name?: string;
  formatted_address?: string;
  address_components?: AddressComponent[];
  geometry?: { location?: { lat?: number; lng?: number } };
}): MappedPlace | null {
  const lat = body.geometry?.location?.lat;
  const lng = body.geometry?.location?.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  const name = (body.name ?? '').trim();
  const address = (body.formatted_address ?? '').trim();
  const label = formatLocationLabel(body.address_components, name || address);
  if (!label) return null;
  return {
    id: (body.place_id ?? '').trim(),
    primaryText: name || label,
    secondaryText: address,
    label,
    lat,
    lng,
  };
}
