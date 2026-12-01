require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { ForbiddenException, NotFoundException, BadRequestException } = require('@nestjs/common');
const { ConversationsService } = require('../src/conversations/conversations.service');

function threadRow(overrides = {}) {
  return {
    id: 'c1',
    playerId: 'player',
    lastMessageAt: new Date('2026-11-20T10:00:00.000Z'),
    lastPreview: 'Hello',
    playerLastReadAt: null,
    ownerLastReadAt: null,
    venue: { id: 'v1', name: 'Arena One', phone: '0300', ownerId: 'owner' },
    player: { id: 'player', name: 'Ali' },
    lastBooking: {
      id: 'b1',
      date: new Date('2026-10-28'),
      startMinutes: 1140,
      court: { name: 'Court 2' },
    },
    ...overrides,
  };
}

function setup({ booking = { id: 'b1', userId: 'player', venueId: 'v1' } } = {}) {
  const conversations = [];
  const messages = [];
  const events = [];
  const prisma = {
    booking: {
      findFirst: async ({ where }) => {
        if (!booking) return null;
        if (where.userId && where.userId !== booking.userId) return null;
        if (where.venueId && where.venueId !== booking.venueId) return null;
        if (where.id && where.id !== booking.id) return null;
        return { id: booking.id, venueId: booking.venueId };
      },
    },
    venue: {
      findUnique: async ({ where }) =>
        where.id === 'v1' ? { id: 'v1' } : null,
    },
    conversation: {
      findMany: async ({ where, take }) => {
        const hideEmpty = JSON.stringify(where).includes('lastMessageAt');
        const rows = conversations.filter((row) => {
          if (hideEmpty && !row.lastMessageAt) return false;
          return row.playerId === 'player' || row.venue.ownerId === 'player';
        });
        return rows.slice(0, take);
      },
      findFirst: async ({ where }) => {
        return (
          conversations.find((row) => {
            if (where.id && row.id !== where.id) return false;
            const or = where.OR;
            if (!Array.isArray(or)) return true;
            return or.some((clause) => {
              if (clause.playerId) return row.playerId === clause.playerId;
              if (clause.venue?.ownerId) return row.venue.ownerId === clause.venue.ownerId;
              return false;
            });
          }) ?? null
        );
      },
      upsert: async ({ where, create, update, include }) => {
        let row = conversations.find(
          (c) =>
            c.venueId === where.venueId_playerId.venueId &&
            c.playerId === where.venueId_playerId.playerId,
        );
        if (!row) {
          row = threadRow({
            ...create,
            venueId: create.venueId,
            id: 'c1',
            lastMessageAt: null,
            lastPreview: '',
          });
          conversations.push(row);
        } else {
          Object.assign(row, update);
        }
        return include ? row : row;
      },
      update: async ({ where, data }) => {
        const row = conversations.find((c) => c.id === where.id);
        Object.assign(row, data);
        return row;
      },
    },
    chatMessage: {
      findMany: async ({ where, take }) =>
        messages
          .filter((m) => m.conversationId === where.conversationId)
          .slice(0, take),
      create: async ({ data }) => {
        const message = {
          id: `m${messages.length + 1}`,
          createdAt: new Date('2026-11-20T11:00:00.000Z'),
          ...data,
        };
        messages.push(message);
        return message;
      },
    },
    $transaction: async (fn) => fn(prisma),
    $queryRaw: async () =>
      messages.length > 1
        ? [{ conversationId: 'c1', count: messages.filter((m) => m.senderId !== 'player').length }]
        : [],
  };
  const notifications = {
    pushToUser: async (userId, payload, opts) => {
      events.push({ userId, payload, opts });
    },
  };
  const service = new ConversationsService(prisma, notifications);
  return { service, conversations, messages, events, prisma };
}

test('open refuses chat until the player has booked the arena', async () => {
  const { service } = setup({ booking: null });
  await assert.rejects(
    () => service.open('player', { venueId: 'v1' }),
    (error) => error instanceof ForbiddenException,
  );
});

test('open upserts one thread per player+venue and keeps unread honest', async () => {
  const { service, conversations } = setup();
  const first = await service.open('player', { venueId: 'v1', bookingId: 'b1' });
  assert.equal(first.id, 'c1');
  assert.equal(first.venueName, 'Arena One');
  assert.equal(first.unreadCount, 0);
  assert.equal(conversations.length, 1);
  const again = await service.open('player', { venueId: 'v1' });
  assert.equal(again.id, 'c1');
  assert.equal(conversations.length, 1);
});

test('inbox hides empty threads until the first message', async () => {
  const { service, conversations } = setup();
  conversations.push(threadRow({ lastMessageAt: null, lastPreview: '' }));
  const empty = await service.listMine('player');
  assert.equal(empty.items.length, 0);
  conversations[0].lastMessageAt = new Date();
  const live = await service.listMine('player');
  assert.equal(live.items.length, 1);
  assert.equal(live.items[0].title, 'Arena One');
});

test('send stores the body, updates the preview, and pushes the other party', async () => {
  const { service, conversations, events } = setup();
  conversations.push(threadRow());
  const sent = await service.send('player', 'c1', '  Is parking free?  ');
  assert.equal(sent.body, 'Is parking free?');
  assert.equal(sent.mine, true);
  assert.equal(conversations[0].lastPreview, 'Is parking free?');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events[0].userId, 'owner');
  assert.equal(events[0].opts.inbox, false);
  assert.equal(events[0].payload.data.type, 'chat_message');
  assert.equal(events[0].payload.data.conversationId, 'c1');
});

test('blank messages are rejected', async () => {
  const { service, conversations } = setup();
  conversations.push(threadRow());
  await assert.rejects(
    () => service.send('player', 'c1', '   '),
    (error) => error instanceof BadRequestException,
  );
});

test('unknown threads 404', async () => {
  const { service } = setup();
  await assert.rejects(
    () => service.getOne('player', 'missing'),
    (error) => error instanceof NotFoundException,
  );
});
