require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const bcrypt = require('bcrypt');
const { AuthService } = require('../src/auth/auth.service');

const OTP_CODE = '482913';
const OTP_HASH = bcrypt.hashSync(OTP_CODE, 4);
const PLAYER_ROLE = {
  id: 'player-role', name: 'player', ownerId: null, isActive: true,
  permissions: ['bookings.create'],
};

function player(overrides = {}) {
  const user = {
    id: 'player-1', email: 'player@example.com', name: null, phone: null,
    city: null, avatarUrl: null, passwordHash: 'private-password-hash',
    roleId: PLAYER_ROLE.id, referralCode: 'AREANA-PLAYER', status: 'active',
    deletedAt: null, createdAt: new Date(), updatedAt: new Date(),
    ...overrides,
  };
  return {
    ...user,
    profileCompletedAt: Object.hasOwn(overrides, 'profileCompletedAt')
      ? overrides.profileCompletedAt
      : user.name?.trim() && user.phone?.trim() ? new Date() : null,
  };
}

// Match the predicates used by Prisma for conditional OTP/profile writes.
// The fixture keeps persistent state so replay tests exercise the first
// request's effects instead of returning a canned successful response twice.
function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (value === undefined) return true;
    if (key === 'AND') return (Array.isArray(value) ? value : [value]).every((part) => matches(row, part));
    if (key === 'OR') return value.some((part) => matches(row, part));
    if (key === 'NOT') return !(Array.isArray(value) ? value : [value]).some((part) => matches(row, part));
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      return Object.entries(value).every(([operator, expected]) => {
        switch (operator) {
          case 'equals': return row[key] === expected;
          case 'not': return row[key] !== expected;
          case 'gt': return row[key] > expected;
          case 'gte': return row[key] >= expected;
          case 'lt': return row[key] < expected;
          case 'lte': return row[key] <= expected;
          case 'in': return expected.includes(row[key]);
          default: throw new Error(`Unsupported fixture predicate: ${operator}`);
        }
      });
    }
    return row[key] === value;
  });
}

function setup({ user = null, otp = {}, denyConsume = false } = {}) {
  const users = user ? [{ ...user }] : [];
  const record = {
    id: 'otp-1', email: 'player@example.com', codeHash: OTP_HASH,
    attempts: 0, consumedAt: null, createdAt: new Date(),
    expiresAt: new Date(Date.now() + 600_000), ...otp,
  };
  const sessions = [];
  const createdUsers = [];
  const referrals = [];
  const jwtCalls = [];
  const prisma = {
    otpCode: {
      findFirst: async ({ where }) => matches(record, where) ? { ...record } : null,
      update: async ({ where, data }) => {
        assert.equal(where.id, record.id);
        if (data.attempts?.increment) record.attempts += data.attempts.increment;
        return { ...record };
      },
      updateMany: async ({ where, data }) => {
        if (denyConsume || !matches(record, where)) return { count: 0 };
        Object.assign(record, data);
        return { count: 1 };
      },
    },
    role: {
      findFirstOrThrow: async () => ({ ...PLAYER_ROLE }),
      findUniqueOrThrow: async () => ({ ...PLAYER_ROLE }),
    },
    user: {
      findUnique: async ({ where }) => {
        const found = users.find((row) => matches(row, where));
        return found ? { ...found, role: { ...PLAYER_ROLE } } : null;
      },
      findUniqueOrThrow: async ({ where }) => {
        const found = users.find((row) => matches(row, where));
        assert.ok(found, 'expected persisted user');
        return { ...found, role: { ...PLAYER_ROLE } };
      },
      findFirst: async ({ where }) => {
        const found = users.find((row) => matches(row, where));
        return found ? { ...found } : null;
      },
      create: async ({ data }) => {
        createdUsers.push(data);
        const defined = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
        const created = player({ passwordHash: null, ...defined });
        users.push(created);
        return { ...created };
      },
      update: async ({ where, data }) => {
        const found = users.find((row) => matches(row, where));
        assert.ok(found, 'expected user to update');
        Object.assign(found, data);
        return { ...found };
      },
      updateMany: async ({ where, data }) => {
        const found = users.filter((row) => matches(row, where));
        found.forEach((row) => Object.assign(row, data));
        return { count: found.length };
      },
    },
    refreshSession: {
      create: async ({ data }) => {
        const created = { id: `session-${sessions.length + 1}`, ...data };
        sessions.push(created);
        return { ...created };
      },
      update: async ({ where, data }) => {
        const found = sessions.find((row) => matches(row, where));
        assert.ok(found, 'expected refresh session to update');
        Object.assign(found, data);
        return { ...found };
      },
    },
  };
  prisma.$transaction = async (callback) => {
    const recordSnapshot = { ...record };
    const usersSnapshot = users.map((row) => ({ ...row }));
    const sessionsSnapshot = sessions.map((row) => ({ ...row }));
    try {
      return await callback(prisma);
    } catch (error) {
      Object.assign(record, recordSnapshot);
      users.splice(0, users.length, ...usersSnapshot);
      sessions.splice(0, sessions.length, ...sessionsSnapshot);
      throw error;
    }
  };
  const jwt = {
    signAsync: async (payload, options) => {
      jwtCalls.push({ payload, options });
      return options.secret === 'access-secret' ? 'jwt-access-token' : 'jwt-refresh-token';
    },
  };
  const config = {
    get: (key) => ({
      'jwt.accessSecret': 'access-secret', 'jwt.refreshSecret': 'refresh-secret',
      'jwt.accessTtl': 900, 'jwt.refreshTtl': 86_400,
    })[key],
  };
  const referralService = {
    handleSignupReferral: async (id, code) => {
      referrals.push({ id, code });
      return { status: 'applied', promo: { code: 'WELCOME-123456' } };
    },
  };
  const auth = new AuthService(prisma, jwt, config, {}, referralService);
  return { auth, prisma, users, createdUsers, record, sessions, referrals, jwtCalls };
}

function rejectsStatus(status) {
  return (error) => {
    assert.equal(error.getStatus(), status);
    return true;
  };
}

test('first OTP verification accepts email and code and returns the requested nested session', async () => {
  const { auth, users, createdUsers, record, sessions } = setup();
  const response = await auth.verifyOtp({ email: ' Player@Example.com ', code: OTP_CODE });
  assert.equal(response.success, true);
  assert.equal(response.message, 'OTP verified successfully');
  assert.equal(response.data.accessToken, 'jwt-access-token');
  assert.equal(response.data.refreshToken, 'jwt-refresh-token');
  assert.equal(response.data.isComplete, false);
  assert.equal(response.data.isProfileCompleted, false);
  assert.equal(response.data.user.isComplete, false);
  assert.equal(response.data.user.id, users[0].id);
  assert.equal(response.data.user.email, 'player@example.com');
  assert.equal(response.data.user.name, null);
  assert.equal(response.data.user.profileImage, null);
  assert.equal(createdUsers.length, 1);
  assert.equal(users[0].status, 'active');
  assert.equal(users[0].phone, null);
  assert.equal(users[0].profileCompletedAt, null);
  assert.match(users[0].referralCode, /^AREANA-/);
  assert.ok(record.consumedAt instanceof Date);
  assert.equal(sessions.length, 1);
  assert.notEqual(sessions[0].tokenHash, 'jwt-refresh-token');
  assert.notEqual(sessions[0].tokenHash, 'pending');
  assert.equal(response.data.expiresAt, record.expiresAt.toISOString());
  assert.equal(response.data.ttlSeconds, 600);
  assert.equal(response.data.referralStatus, 'none');
  assert.equal(response.data.welcomePromoCode, null);
  assert.equal('passwordHash' in response.data.user, false);
});

test('a returning completed profile carries its completion flag, phone, city and profile image', async () => {
  const existing = player({ name: 'Ali', phone: '03001234567', city: 'Lahore', avatarUrl: 'https://example.test/avatar.webp' });
  const { auth, createdUsers } = setup({ user: existing });
  const { data } = await auth.verifyOtp({ email: existing.email, code: OTP_CODE });
  assert.equal(data.isComplete, true);
  assert.equal(data.isProfileCompleted, true);
  assert.equal(data.user.name, 'Ali');
  assert.equal(data.user.phone, existing.phone);
  assert.equal(data.user.city, 'Lahore');
  assert.equal(data.user.profileImage, existing.avatarUrl);
  assert.equal('passwordHash' in data.user, false);
  assert.equal(createdUsers.length, 0);
});

for (const fields of [{ name: null, phone: null }, { name: 'Ali', phone: null }, { name: '  ', phone: '03001234567' }]) {
  test(`returning incomplete profile remains incomplete: ${JSON.stringify(fields)}`, async () => {
    const { auth } = setup({ user: player(fields) });
    const { data } = await auth.verifyOtp({ email: 'player@example.com', code: OTP_CODE });
    assert.equal(data.isComplete, false);
    assert.equal(data.isProfileCompleted, false);
  });
}

test('a verified OTP cannot be replayed to issue a second session', async () => {
  const { auth, sessions } = setup();
  await auth.verifyOtp({ email: 'player@example.com', code: OTP_CODE });
  await assert.rejects(auth.verifyOtp({ email: 'player@example.com', code: OTP_CODE }), rejectsStatus(401));
  assert.equal(sessions.length, 1);
});

test('wrong OTP increments the attempt counter without creating a user or session', async () => {
  const { auth, record, users, sessions } = setup();
  await assert.rejects(auth.verifyOtp({ email: 'player@example.com', code: '111111' }), rejectsStatus(401));
  assert.equal(record.attempts, 1);
  assert.equal(record.consumedAt, null);
  assert.equal(users.length, 0);
  assert.equal(sessions.length, 0);
});

for (const otp of [
  { expiresAt: new Date(Date.now() - 60_000) },
  { consumedAt: new Date() },
  { attempts: 5 },
]) {
  test(`expired, consumed or blocked OTP is rejected: ${Object.keys(otp)[0]}`, async () => {
    const { auth, users, sessions } = setup({ otp });
    await assert.rejects(auth.verifyOtp({ email: 'player@example.com', code: OTP_CODE }), rejectsStatus(401));
    assert.equal(users.length, 0);
    assert.equal(sessions.length, 0);
  });
}

test('an OTP superseded while verification is running cannot issue a session', async () => {
  const { auth, sessions } = setup({ user: player(), denyConsume: true });
  await assert.rejects(auth.verifyOtp({ email: 'player@example.com', code: OTP_CODE }), rejectsStatus(401));
  assert.equal(sessions.length, 0);
});

test('a failed account insert rolls back the OTP claim so it can be retried', async () => {
  const { auth, prisma, record, sessions } = setup();
  const failure = new Error('database unavailable');
  prisma.user.create = async () => { throw failure; };
  await assert.rejects(auth.verifyOtp({ email: 'player@example.com', code: OTP_CODE }), (error) => error === failure);
  assert.equal(record.consumedAt, null);
  assert.equal(sessions.length, 0);
});

test('suspended accounts cannot verify OTP or obtain a session', async () => {
  const { auth, record, sessions } = setup({ user: player({ status: 'suspended' }) });
  await assert.rejects(auth.verifyOtp({ email: 'player@example.com', code: OTP_CODE }), rejectsStatus(403));
  assert.equal(sessions.length, 0);
  assert.equal(record.consumedAt, null);
});

test('profile completion updates the verified account without replaying OTP or issuing new tokens', async () => {
  const { auth, users, record, sessions } = setup();
  const verified = await auth.verifyOtp({ email: 'player@example.com', code: OTP_CODE });
  const consumedAt = record.consumedAt;
  const response = await auth.completeProfile(verified.data.user.id, {
    name: ' Ahmed Khan ', phone: ' +92 300 1234567 ', city: ' Lahore ',
  });
  assert.equal(response.success, true);
  assert.equal(response.message, 'Profile completed successfully');
  assert.equal(response.data.isProfileCompleted, true);
  assert.equal(response.data.user.id, verified.data.user.id);
  assert.equal(response.data.user.name, 'Ahmed Khan');
  assert.equal(response.data.user.phone, '+92 300 1234567');
  assert.equal(response.data.user.city, 'Lahore');
  assert.equal(users[0].name, 'Ahmed Khan');
  assert.equal(users[0].phone, '+92 300 1234567');
  assert.equal(users[0].city, 'Lahore');
  assert.ok(users[0].profileCompletedAt instanceof Date);
  assert.equal(record.consumedAt, consumedAt);
  assert.equal(sessions.length, 1);
  assert.equal('passwordHash' in response.data.user, false);
  assert.equal('accessToken' in response.data, false);
  assert.equal('refreshToken' in response.data, false);
});

test('an incomplete returning account can finish its profile after the OTP expires', async () => {
  const { auth, record, users } = setup({
    user: player(), otp: { consumedAt: new Date(), expiresAt: new Date(Date.now() - 60_000) },
  });
  const response = await auth.completeProfile('player-1', { name: 'Ali', phone: '03001234567' });
  assert.equal(response.data.isProfileCompleted, true);
  assert.equal(users[0].name, 'Ali');
  assert.ok(record.expiresAt < new Date());
});

test('profile completion applies a signup referral and preserves its outcome', async () => {
  const { auth, referrals } = setup({ user: player() });
  const response = await auth.completeProfile('player-1', {
    name: 'Ali', phone: '03001234567', referralCode: 'AREANA-FRIEND',
  });
  assert.equal(referrals.length, 1);
  assert.equal(referrals[0].id, 'player-1');
  assert.equal(response.data.referralStatus, 'applied');
  assert.equal(response.data.welcomePromoCode, 'WELCOME-123456');
});

for (const dto of [
  { phone: '03001234567' },
  { name: 'Ali' },
  { name: '   ', phone: '03001234567' },
  { name: 'Ali', phone: '   ' },
  { name: 'Ali', phone: 'phone@example.com' },
  { name: 'Ali', phone: '+ ( ) -' },
]) {
  test(`invalid profile is rejected without persistence: ${JSON.stringify(dto)}`, async () => {
    const { auth, users, referrals } = setup({ user: player() });
    await assert.rejects(auth.completeProfile('player-1', dto), rejectsStatus(400));
    assert.equal(users[0].name, null);
    assert.equal(users[0].phone, null);
    assert.equal(referrals.length, 0);
  });
}

test('completed accounts cannot repeat signup profile completion or reapply referrals', async () => {
  const { auth, users, referrals } = setup({ user: player({ name: 'Ali', phone: '03001234567' }) });
  await assert.rejects(auth.completeProfile('player-1', {
    name: 'Changed name', phone: '03009999999', referralCode: 'AREANA-FRIEND',
  }), rejectsStatus(409));
  assert.equal(users[0].name, 'Ali');
  assert.equal(users[0].phone, '03001234567');
  assert.equal(referrals.length, 0);
});

test('clearing a previously completed phone does not restore signup referral eligibility', async () => {
  const completedAt = new Date(Date.now() - 86_400_000);
  const { auth, users, referrals } = setup({
    user: player({ name: 'Ali', phone: null, profileCompletedAt: completedAt }),
  });
  users.push(player({ id: 'friend-1', email: 'friend@example.com', referralCode: 'AREANA-FRIEND' }));
  const response = await auth.completeProfile('player-1', {
    name: 'Ali', phone: '03001234567', referralCode: 'AREANA-FRIEND',
  });
  assert.equal(response.data.isProfileCompleted, true);
  assert.equal(response.data.referralStatus, 'failed');
  assert.equal(response.data.welcomePromoCode, null);
  assert.equal(referrals.length, 0);
  assert.equal(users[0].profileCompletedAt.getTime(), completedAt.getTime());
});

test('profile completion rejects a missing or inactive account', async () => {
  const missing = setup();
  await assert.rejects(missing.auth.completeProfile('unknown', { name: 'Ali', phone: '03001234567' }), rejectsStatus(401));
  const inactive = setup({ user: player({ status: 'suspended' }) });
  await assert.rejects(inactive.auth.completeProfile('player-1', { name: 'Ali', phone: '03001234567' }), rejectsStatus(403));
  assert.equal(inactive.users[0].name, null);
});
