/** Access: the player, the venue owner, or venue staff. */
export function conversationAccessWhere(userId: string) {
  return {
    OR: [
      { playerId: userId },
      { venue: { ownerId: userId } },
      { venue: { staff: { some: { userId } } } },
    ],
  };
}

export function isArenaSide(userId: string, playerId: string): boolean {
  return userId !== playerId;
}

export function previewOf(body: string, max = 80): string {
  const text = body.trim().replace(/\s+/g, ' ');
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 3))}...`;
}

export function readAtFor(
  userId: string,
  row: { playerId: string; playerLastReadAt: Date | null; ownerLastReadAt: Date | null },
): Date | null {
  return userId === row.playerId ? row.playerLastReadAt : row.ownerLastReadAt;
}
