/** Browser page for `https://api.arenax.buzz/venues/:id`. */
export function venueShareHtml(venue: {
  name?: string;
  address?: string | null;
  city?: string | null;
  rating?: unknown;
  ratingCount?: number | null;
  images?: string[] | null;
}): string {
  const name = text(venue.name, 'Venue');
  const place = [venue.address, venue.city]
    .map((part) => (part ?? '').trim())
    .filter((part) => part.length > 0)
    .join(', ');
  const ratingValue = Number(venue.rating);
  const rating =
    Number.isFinite(ratingValue) && ratingValue > 0
      ? `${ratingValue.toFixed(1)} · ${venue.ratingCount ?? 0} reviews`
      : '';
  const image = Array.isArray(venue.images)
    ? venue.images.find((item) => typeof item === 'string' && item.startsWith('http'))
    : undefined;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(name)} — Areana</title>
<meta property="og:title" content="${escapeHtml(name)}"/>
<meta property="og:description" content="${escapeHtml(place || 'Book this venue on Areana')}"/>
${image ? `<meta property="og:image" content="${escapeHtml(image)}"/>` : ''}
<style>
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f6f7f4;color:#14231b}
  main{max-width:440px;margin:0 auto;padding:28px 20px 40px}
  img{width:100%;height:220px;object-fit:cover;border-radius:18px;background:#dfe8e2}
  h1{font-size:28px;line-height:1.15;margin:18px 0 8px}
  p{margin:0 0 8px;color:#5c6b62}
  .rating{color:#8a5a00;font-weight:700}
  a{display:inline-block;margin-top:18px;background:#143026;color:#fff;text-decoration:none;border-radius:999px;padding:12px 18px;font-weight:700}
</style>
</head>
<body>
<main>
${image ? `<img src="${escapeHtml(image)}" alt=""/>` : ''}
<h1>${escapeHtml(name)}</h1>
${place ? `<p>${escapeHtml(place)}</p>` : ''}
${rating ? `<p class="rating">${escapeHtml(rating)}</p>` : ''}
<p>Open this page in the Areana app to book a slot.</p>
</main>
</body>
</html>`;
}

export function venueMissingHtml(): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Venue — Areana</title></head>
<body style="font-family:-apple-system,sans-serif;padding:32px;color:#14231b">
<h1>Venue not found</h1>
<p>This link does not match a venue on Areana.</p>
</body></html>`;
}

function text(value: string | undefined, fallback: string): string {
  const trimmed = (value ?? '').trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
