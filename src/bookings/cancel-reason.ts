import { BadRequestException } from '@nestjs/common';

export const CANCEL_REASON_MAX = 200;

/** Preset labels the apps offer. "Other" is stored as the player's own text. */
export const CANCEL_REASON_PRESETS = [
  'Change of plans',
  'Found another venue',
  'Weather',
  'Booked the wrong slot',
] as const;

/**
 * Trim and cap a cancel reason. Blank stays null so older clients that
 * PATCH cancel with no body keep working. Over-long text is rejected
 * rather than silently truncated.
 */
export function normalizeCancelReason(raw?: string | null): string | null {
  if (raw == null) return null;
  const reason = raw.trim().replace(/\s+/g, ' ');
  if (!reason) return null;
  if (reason.length > CANCEL_REASON_MAX) {
    throw new BadRequestException(
      `Cancel reason must be ${CANCEL_REASON_MAX} characters or fewer`,
    );
  }
  return reason;
}
