import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../common/prisma';
import { cursorPage, keysetWhere, pageLimit } from '../common/pagination';
import { NotificationsService } from '../notifications/notifications.service';
import {
  conversationAccessWhere,
  isArenaSide,
  previewOf,
} from './conversation-query';
import { OpenConversationDto } from './dto';

const THREAD_INCLUDE = {
  venue: {
    select: {
      id: true,
      name: true,
      phone: true,
      ownerId: true,
    },
  },
  player: { select: { id: true, name: true } },
  lastBooking: {
    select: {
      id: true,
      date: true,
      startMinutes: true,
      court: { select: { name: true } },
    },
  },
} as const;

@Injectable()
export class ConversationsService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
  ) {}

  async listMine(userId: string, cursor?: string, rawLimit?: number, q?: string) {
    const limit = pageLimit(rawLimit, 30);
    const query = q?.trim();
    const rows = await this.prisma.conversation.findMany({
      where: {
        AND: [
          conversationAccessWhere(userId),
          { lastMessageAt: { not: null } },
          query
            ? {
                OR: [
                  { lastPreview: { contains: query, mode: 'insensitive' } },
                  { venue: { name: { contains: query, mode: 'insensitive' } } },
                  { player: { name: { contains: query, mode: 'insensitive' } } },
                ],
              }
            : {},
          keysetWhere(cursor, 'lastMessageAt', 'desc'),
        ],
      },
      include: THREAD_INCLUDE,
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = cursorPage(rows, limit, (row) => row.lastMessageAt ?? row.createdAt);
    const unread = await this.unreadByThread(
      userId,
      page.items.map((row) => row.id),
    );
    const items = page.items.map((row) => this.toThread(row, userId, unread.get(row.id) ?? 0));
    return { ...page, items };
  }

  async open(userId: string, dto: OpenConversationDto) {
    const booking = dto.bookingId
      ? await this.prisma.booking.findFirst({
          where: { id: dto.bookingId, userId, venueId: dto.venueId },
          select: { id: true, venueId: true },
        })
      : await this.prisma.booking.findFirst({
          where: { userId, venueId: dto.venueId },
          select: { id: true, venueId: true },
          orderBy: { createdAt: 'desc' },
        });
    if (!booking) {
      throw new ForbiddenException('Chat opens after you book this arena');
    }
    const venue = await this.prisma.venue.findUnique({
      where: { id: booking.venueId },
      select: { id: true },
    });
    if (!venue) throw new NotFoundException('Venue not found');

    const row = await this.prisma.conversation.upsert({
      where: { venueId_playerId: { venueId: booking.venueId, playerId: userId } },
      create: {
        venueId: booking.venueId,
        playerId: userId,
        lastBookingId: booking.id,
      },
      update: { lastBookingId: booking.id },
      include: THREAD_INCLUDE,
    });
    const unread = await this.unreadByThread(userId, [row.id]);
    return this.toThread(row, userId, unread.get(row.id) ?? 0);
  }

  async getOne(userId: string, id: string) {
    const row = await this.requireAccess(userId, id);
    const unread = await this.unreadByThread(userId, [row.id]);
    return this.toThread(row, userId, unread.get(row.id) ?? 0);
  }

  async listMessages(userId: string, id: string, cursor?: string, rawLimit?: number) {
    await this.requireAccess(userId, id);
    const limit = pageLimit(rawLimit, 40);
    const rows = await this.prisma.chatMessage.findMany({
      where: { conversationId: id, ...keysetWhere(cursor, 'createdAt', 'desc') },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = cursorPage(rows, limit);
    return {
      ...page,
      items: page.items.map((msg) => ({
        id: msg.id,
        senderId: msg.senderId,
        body: msg.body,
        createdAt: msg.createdAt.toISOString(),
        mine: msg.senderId === userId,
      })),
    };
  }

  async send(userId: string, id: string, rawBody: string) {
    const body = rawBody.trim();
    if (!body) throw new BadRequestException('Message cannot be empty');
    const row = await this.requireAccess(userId, id);
    const created = await this.prisma.$transaction(async (tx) => {
      const message = await tx.chatMessage.create({
        data: { conversationId: id, senderId: userId, body },
      });
      const now = message.createdAt;
      await tx.conversation.update({
        where: { id },
        data: {
          lastMessageAt: now,
          lastPreview: previewOf(body),
          ...(userId === row.playerId
            ? { playerLastReadAt: now }
            : { ownerLastReadAt: now }),
        },
      });
      return message;
    });

    const otherId = userId === row.playerId ? row.venue.ownerId : row.playerId;
    const fromName =
      userId === row.playerId
        ? row.player.name?.trim() || 'Player'
        : row.venue.name;
    void this.notifications
      .pushToUser(
        otherId,
        {
          title: fromName,
          body: previewOf(body, 120),
          data: {
            type: 'chat_message',
            conversationId: id,
            venueId: row.venue.id,
            link: `/chat/${id}`,
          },
        },
        { inbox: false },
      )
      .catch(() => {});

    return {
      id: created.id,
      senderId: created.senderId,
      body: created.body,
      createdAt: created.createdAt.toISOString(),
      mine: true,
    };
  }

  async markRead(userId: string, id: string) {
    const row = await this.requireAccess(userId, id);
    const now = new Date();
    await this.prisma.conversation.update({
      where: { id },
      data:
        userId === row.playerId
          ? { playerLastReadAt: now }
          : { ownerLastReadAt: now },
    });
    return { ok: true };
  }

  private async requireAccess(userId: string, id: string) {
    const row = await this.prisma.conversation.findFirst({
      where: { id, ...conversationAccessWhere(userId) },
      include: THREAD_INCLUDE,
    });
    if (!row) throw new NotFoundException('Conversation not found');
    return row;
  }

  private async unreadByThread(userId: string, ids: string[]) {
    const counts = new Map<string, number>();
    if (ids.length === 0) return counts;
    const rows = await this.prisma.$queryRaw<Array<{ conversationId: string; count: number }>>(
      Prisma.sql`
        SELECT m."conversationId", COUNT(*)::int AS count
        FROM "ChatMessage" m
        INNER JOIN "Conversation" c ON c.id = m."conversationId"
        WHERE m."conversationId" IN (${Prisma.join(ids)})
          AND m."senderId" <> ${userId}
          AND m."createdAt" > COALESCE(
            CASE WHEN c."playerId" = ${userId}
              THEN c."playerLastReadAt"
              ELSE c."ownerLastReadAt"
            END,
            TIMESTAMPTZ '1970-01-01'
          )
        GROUP BY m."conversationId"
      `,
    );
    for (const row of rows) counts.set(row.conversationId, Number(row.count));
    return counts;
  }

  private toThread(
    row: {
      id: string;
      playerId: string;
      lastMessageAt: Date | null;
      lastPreview: string;
      playerLastReadAt: Date | null;
      ownerLastReadAt: Date | null;
      venue: { id: string; name: string; phone: string | null; ownerId: string };
      player: { id: string; name: string | null };
      lastBooking: {
        id: string;
        date: Date;
        startMinutes: number;
        court: { name: string };
      } | null;
    },
    userId: string,
    unreadCount: number,
  ) {
    const arena = isArenaSide(userId, row.playerId);
    return {
      id: row.id,
      venueId: row.venue.id,
      venueName: row.venue.name,
      venuePhone: row.venue.phone ?? '',
      playerId: row.playerId,
      playerName: row.player.name ?? '',
      title: arena ? row.player.name || 'Player' : row.venue.name,
      lastPreview: row.lastPreview,
      lastMessageAt: row.lastMessageAt?.toISOString() ?? null,
      unreadCount,
      lastBooking: row.lastBooking
        ? {
            id: row.lastBooking.id,
            courtName: row.lastBooking.court.name,
            date: row.lastBooking.date.toISOString().slice(0, 10),
            startMinutes: row.lastBooking.startMinutes,
          }
        : null,
    };
  }
}
