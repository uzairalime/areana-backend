const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export type BookingConfirmedEmailInput = {
  playerName?: string | null;
  venueName: string;
  address: string;
  city?: string | null;
  lat?: number | null;
  lng?: number | null;
  date: Date | string;
  startMinutes: number;
  endMinutes: number;
  courtName: string;
  sport?: string | null;
  code: string;
  amount: number;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function minutesLabel(minutes: number): string {
  const safe = Number.isFinite(minutes) ? Math.max(0, Math.floor(minutes)) : 0;
  return `${pad(Math.floor(safe / 60))}:${pad(safe % 60)}`;
}

function dateLabel(date: Date | string): string {
  const parsed = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(parsed.getTime())) return String(date);
  return `${parsed.getUTCDate()} ${MONTHS[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}`;
}

function locationLine(input: BookingConfirmedEmailInput): string {
  return [input.address.trim(), input.city?.trim()].filter(Boolean).join(', ');
}

function mapsUrl(input: BookingConfirmedEmailInput): string {
  if (typeof input.lat === 'number' && typeof input.lng === 'number') {
    return `https://maps.google.com/?q=${input.lat},${input.lng}`;
  }
  const query = locationLine(input);
  return query ? `https://maps.google.com/?q=${encodeURIComponent(query)}` : '';
}

export function bookingConfirmedEmailContent(
  input: BookingConfirmedEmailInput,
): { subject: string; text: string; html: string } {
  const venue = input.venueName.trim() || 'Areana';
  const location = locationLine(input);
  const whenDate = dateLabel(input.date);
  const whenTime = `${minutesLabel(input.startMinutes)} – ${minutesLabel(input.endMinutes)}`;
  const amount = `Rs ${Math.round(Number(input.amount) || 0).toLocaleString('en-PK')}`;
  const maps = mapsUrl(input);
  const greeting = input.playerName?.trim()
    ? `Hi ${input.playerName.trim()},`
    : 'Hi,';
  const subject = `Booking confirmed — ${venue}`;
  const text = [
    'Areana',
    '',
    greeting,
    '',
    `Your court is booked. Show this email or your booking code at the front desk.`,
    '',
    `Arena: ${venue}`,
    location ? `Location: ${location}` : '',
    `Date: ${whenDate}`,
    `Time: ${whenTime}`,
    `Court: ${input.courtName}${input.sport ? ` · ${input.sport}` : ''}`,
    `Booking code: ${input.code}`,
    `Amount due at ground: ${amount}`,
    maps ? `Directions: ${maps}` : '',
    '',
    'Pay at the venue when you arrive unless you have already paid.',
    '',
    'Areana — book a court, join a game.',
  ]
    .filter((line) => line !== '')
    .join('\n');

  const safeVenue = escapeHtml(venue);
  const safeLocation = escapeHtml(location || 'See the Areana app for directions');
  const safeCourt = escapeHtml(input.courtName);
  const safeSport = input.sport ? escapeHtml(input.sport) : '';
  const safeCode = escapeHtml(input.code);
  const safeGreeting = escapeHtml(greeting);
  const mapsHref = maps ? escapeHtml(maps) : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F3F5F2;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F3F5F2;margin:0;padding:0;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #E1E6E1;">
          <tr>
            <td style="background-color:#0F3D2B;padding:28px 32px 24px;">
              <p style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:22px;line-height:1;letter-spacing:3px;color:#ffffff;font-weight:700;">AREANA</p>
              <p style="margin:10px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.4;color:#CDF36B;">Your court is confirmed</p>
            </td>
          </tr>
          <tr>
            <td style="height:4px;background-color:#CDF36B;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:32px 32px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
              <p style="margin:0;font-size:15px;line-height:1.6;color:#33433B;">${safeGreeting}</p>
              <h1 style="margin:12px 0 0;font-size:24px;line-height:1.3;font-weight:700;color:#0D1B14;">Slot booked</h1>
              <p style="margin:12px 0 0;font-size:15px;line-height:1.6;color:#33433B;">Show your booking code at the front desk and pay when you arrive.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px 8px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F3F5F2;border-radius:12px;">
                <tr>
                  <td style="padding:18px 20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                    <p style="margin:0;font-size:13px;letter-spacing:1.1px;text-transform:uppercase;color:#5B6B63;font-weight:700;">Arena</p>
                    <p style="margin:6px 0 0;font-size:18px;line-height:1.3;font-weight:800;color:#0D1B14;">${safeVenue}</p>
                    <p style="margin:8px 0 0;font-size:14px;line-height:1.5;color:#33433B;">${safeLocation}</p>
                    ${mapsHref ? `<p style="margin:10px 0 0;"><a href="${mapsHref}" style="color:#0F3D2B;font-weight:700;font-size:14px;">Get directions</a></p>` : ''}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 32px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
              <p style="margin:12px 0 0;font-size:13px;color:#5B6B63;font-weight:700;">Date</p>
              <p style="margin:4px 0 0;font-size:16px;font-weight:800;color:#0D1B14;">${escapeHtml(whenDate)}</p>
              <p style="margin:12px 0 0;font-size:13px;color:#5B6B63;font-weight:700;">Time</p>
              <p style="margin:4px 0 0;font-size:16px;font-weight:800;color:#0D1B14;">${escapeHtml(whenTime)}</p>
              <p style="margin:12px 0 0;font-size:13px;color:#5B6B63;font-weight:700;">Court</p>
              <p style="margin:4px 0 0;font-size:16px;font-weight:800;color:#0D1B14;">${safeCourt}${safeSport ? ` · ${safeSport}` : ''}</p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:16px 32px 8px;">
              <table role="presentation" cellpadding="0" cellspacing="0" style="background-color:#E3F1E8;border-radius:12px;border:1px solid #D3DAD5;">
                <tr>
                  <td style="padding:16px 28px;font-family:'SF Mono',SFMono-Regular,ui-monospace,Menlo,Consolas,monospace;font-size:22px;letter-spacing:3px;font-weight:700;color:#0F3D2B;">
                    ${safeCode}
                  </td>
                </tr>
              </table>
              <p style="margin:8px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;color:#5B6B63;">Booking code</p>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 32px 28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
              <p style="margin:0;font-size:13px;color:#5B6B63;">Amount due at ground</p>
              <p style="margin:4px 0 0;font-size:22px;font-weight:800;color:#0D1B14;">${escapeHtml(amount)}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 32px 28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;border-top:1px solid #E1E6E1;">
              <p style="margin:20px 0 0;font-size:12px;line-height:1.5;color:#8A958F;">Areana · Courts, games, and bookings</p>
              <p style="margin:4px 0 0;font-size:12px;line-height:1.5;color:#8A958F;">This is an automated message. Please do not reply.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}
