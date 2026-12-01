export type PushMessage = {
  title: string;
  body: string;
  data?: Record<string, unknown>;
};

export function stringifyFcmData(
  data?: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (value === undefined || value === null) continue;
    out[key] = String(value);
  }
  return out;
}

/** Matches Flutter `NotificationDetailsProvider` channel ids. */
export function androidChannelId(type?: string): string {
  const value = (type ?? '').toLowerCase();
  if (value.includes('remind')) return 'pitchside_reminder';
  if (value.includes('offer')) return 'pitchside_offer';
  if (value.includes('cancel')) return 'pitchside_cancel';
  if (value.includes('chat') || value.includes('update')) return 'pitchside_update';
  return 'pitchside_booking';
}

/** Multicast payload for Android + iOS. Data values must be strings. */
export function buildMulticastPayload(tokens: string[], msg: PushMessage) {
  const data = stringifyFcmData(msg.data);
  return {
    tokens,
    notification: { title: msg.title, body: msg.body },
    data,
    android: {
      priority: 'high' as const,
      notification: {
        channelId: androidChannelId(data.type),
        clickAction: 'FLUTTER_NOTIFICATION_CLICK',
        icon: 'ic_notification',
      },
    },
    apns: {
      headers: { 'apns-priority': '10' },
      payload: {
        aps: { sound: 'default' },
      },
    },
  };
}
