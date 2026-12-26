export type BookingNoticeType =
  | 'booking_created'
  | 'booking_confirmed'
  | 'booking_cancelled'
  | 'booking_rejected'
  | 'booking_updated';

export type BookingNoticeActor = 'player' | 'owner' | 'system';

export function bookingNoticeCopy(input: {
  type: BookingNoticeType;
  venueName: string;
  when: string;
  actor?: BookingNoticeActor;
  reason?: string;
}): { player: { title: string; body: string }; owner: { title: string; body: string } } {
  const venue = input.venueName;
  const when = input.when;
  const reason = input.reason?.trim();
  switch (input.type) {
    case 'booking_created':
      return {
        player: {
          title: 'Booking requested',
          body: `Your request at ${venue} (${when}) was sent to the arena.`,
        },
        owner: {
          title: 'New booking request',
          body: `A player requested a slot at ${venue} (${when}).`,
        },
      };
    case 'booking_confirmed':
      return {
        player: {
          title: 'Booking confirmed',
          body: `Your slot at ${venue} (${when}) is confirmed. See you there!`,
        },
        owner: {
          title: 'New booking',
          body: `A booking at ${venue} (${when}) is confirmed.`,
        },
      };
    case 'booking_rejected':
      return {
        player: {
          title: 'Booking not approved',
          body: `Your request at ${venue} (${when}) was not approved.${reason ? ` Reason: ${reason}` : ''}`,
        },
        owner: {
          title: 'Booking declined',
          body: `You declined a request at ${venue} (${when}).`,
        },
      };
    case 'booking_updated':
      return {
        player: {
          title: 'Booking updated',
          body: `Your booking at ${venue} (${when}) was updated.`,
        },
        owner: {
          title: 'Booking updated',
          body: `A booking at ${venue} (${when}) was updated.`,
        },
      };
    case 'booking_cancelled':
    default: {
      const byPlayer = input.actor === 'player';
      const byOwner = input.actor === 'owner';
      return {
        player: {
          title: 'Booking cancelled',
          body: byPlayer
            ? `You cancelled your booking at ${venue} (${when}).`
            : `Your booking at ${venue} (${when}) was cancelled${byOwner ? ' by the arena' : ''}.${reason ? ` ${reason}` : ''}`,
        },
        owner: {
          title: 'Booking cancelled',
          body: byPlayer
            ? `A player cancelled their booking at ${venue} (${when}).${reason ? ` ${reason}` : ''}`
            : byOwner
              ? `You cancelled a booking at ${venue} (${when}).`
              : `A booking at ${venue} (${when}) was cancelled.${reason ? ` ${reason}` : ''}`,
        },
      };
    }
  }
}
