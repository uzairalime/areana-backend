/**
 * Player sign-in email. Table layout and inline styles so the code
 * stays readable in Gmail, Apple Mail, and Outlook.
 */
export function otpEmailContent(code: string): { subject: string; text: string; html: string } {
  const safeCode = code.replace(/[^\d]/g, '');
  const subject = 'Your Areana sign-in code';
  const text = [
    'Areana',
    '',
    `Your sign-in code is ${safeCode}.`,
    '',
    'This code expires in 10 minutes. Enter it in the Areana app to continue.',
    '',
    'If you did not request this code, you can ignore this email. Your account stays secure, and no one can sign in without the code.',
    '',
    'Areana — book a court, join a game.',
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${subject}</title>
</head>
<body style="margin:0;padding:0;background-color:#F3F5F2;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">
    Your Areana sign-in code is ${safeCode}. It expires in 10 minutes.
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F3F5F2;margin:0;padding:0;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background-color:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #E1E6E1;">
          <tr>
            <td style="background-color:#0F3D2B;padding:28px 32px 24px;">
              <p style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:22px;line-height:1;letter-spacing:3px;color:#ffffff;font-weight:700;">AREANA</p>
              <p style="margin:10px 0 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13px;line-height:1.4;color:#CDF36B;">Book a court. Join a game.</p>
            </td>
          </tr>
          <tr>
            <td style="height:4px;background-color:#CDF36B;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:32px 32px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
              <p style="margin:0;font-size:13px;line-height:1.4;letter-spacing:1.2px;text-transform:uppercase;color:#5B6B63;font-weight:700;">Sign-in code</p>
              <h1 style="margin:8px 0 0;font-size:24px;line-height:1.3;font-weight:700;color:#0D1B14;">Use this code to continue</h1>
              <p style="margin:12px 0 0;font-size:15px;line-height:1.6;color:#33433B;">Enter the code below in the Areana app. It is valid for 10 minutes and can only be used once.</p>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:24px 32px 8px;">
              <table role="presentation" cellpadding="0" cellspacing="0" style="background-color:#E3F1E8;border-radius:12px;border:1px solid #D3DAD5;">
                <tr>
                  <td style="padding:18px 36px;font-family:'SF Mono',SFMono-Regular,ui-monospace,Menlo,Consolas,monospace;font-size:34px;line-height:1;letter-spacing:10px;font-weight:700;color:#0F3D2B;">
                    ${safeCode}
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
              <p style="margin:0;font-size:14px;line-height:1.6;color:#33433B;"><strong style="color:#0D1B14;">Expires in 10 minutes.</strong> If the code expires, request a new one from the app.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 32px 32px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F3F5F2;border-radius:10px;">
                <tr>
                  <td style="padding:14px 16px;font-size:13px;line-height:1.55;color:#5B6B63;">
                    Areana will never ask you to share this code. If you did not try to sign in, ignore this email — your account remains unchanged.
                  </td>
                </tr>
              </table>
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
