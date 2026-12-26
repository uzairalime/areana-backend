require('reflect-metadata');
const assert = require('node:assert/strict');
const test = require('node:test');
const { createSign, generateKeyPairSync } = require('node:crypto');
const { UnauthorizedException, ServiceUnavailableException, ForbiddenException, BadRequestException } = require('@nestjs/common');
const { SocialTokenVerifier } = require('../src/auth/social-token.verifier');
const { AuthService } = require('../src/auth/auth.service');

const GOOGLE_AUD = 'web.apps.googleusercontent.com';
const APPLE_AUD = 'com.zorixsolutions.arana';

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

function setupKeys() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  jwk.kid = 'test-kid';
  jwk.alg = 'RS256';
  jwk.use = 'sig';
  return { privateKey, jwk };
}

function signJwt(privateKey, payload, kid = 'test-kid') {
  const header = b64url({ alg: 'RS256', kid });
  const body = b64url(payload);
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  return `${header}.${body}.${signer.sign(privateKey).toString('base64url')}`;
}

function verifier({ google, appleKeys, config } = {}) {
  const fetchImpl = async (url) => {
    if (url.includes('oauth2.googleapis.com/tokeninfo')) {
      return { ok: true, status: 200, json: async () => google };
    }
    if (url.includes('appleid.apple.com/auth/keys')) {
      return { ok: true, status: 200, json: async () => ({ keys: appleKeys ?? [] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const cfg = {
    get: (key) =>
      ({
        googleClientIds: [GOOGLE_AUD],
        appleClientIds: [APPLE_AUD],
        ...config,
      })[key],
  };
  return new SocialTokenVerifier(cfg).withFetch(fetchImpl);
}

test('rejects Google when client IDs are not configured', async () => {
  const v = verifier({ config: { googleClientIds: [] } });
  await assert.rejects(
    () => v.verify('google', 'a.b.c'),
    (error) => error instanceof ServiceUnavailableException,
  );
});

test('verifies a Google ID token against the configured audience', async () => {
  const v = verifier({
    google: {
      iss: 'https://accounts.google.com',
      aud: GOOGLE_AUD,
      sub: 'g-1',
      email: 'player@example.com',
      email_verified: 'true',
      name: 'Ali',
      picture: 'https://example.test/a.png',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
  });
  const identity = await v.verify('google', 'aaa.bbb.ccc');
  assert.equal(identity.provider, 'google');
  assert.equal(identity.subject, 'g-1');
  assert.equal(identity.email, 'player@example.com');
  assert.equal(identity.name, 'Ali');
  assert.equal(identity.emailVerified, true);
});

test('accepts Android and iOS Google client audiences', async () => {
  const android =
    '404837736422-q2c7hr5bm655qql40m2kgfq5lkf9bcbh.apps.googleusercontent.com';
  const ios =
    '404837736422-nhs8s9781o6e9m8151inncnhuqpgs9is.apps.googleusercontent.com';
  for (const aud of [android, ios]) {
    const v = verifier({
      config: { googleClientIds: [android, ios] },
      google: {
        iss: 'https://accounts.google.com',
        aud,
        sub: `g-${aud.slice(12, 20)}`,
        email: 'player@example.com',
        email_verified: true,
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
    });
    const identity = await v.verify('google', 'aaa.bbb.ccc');
    assert.equal(identity.provider, 'google');
    assert.equal(identity.subject, `g-${aud.slice(12, 20)}`);
  }
});

test('defaults Google audiences to the Android, iOS, and web client IDs', () => {
  const loadConfig = require('../src/config').default;
  const prev = process.env.GOOGLE_CLIENT_IDS;
  delete process.env.GOOGLE_CLIENT_IDS;
  try {
    assert.deepEqual(loadConfig().googleClientIds, [
      '404837736422-q2c7hr5bm655qql40m2kgfq5lkf9bcbh.apps.googleusercontent.com',
      '404837736422-nhs8s9781o6e9m8151inncnhuqpgs9is.apps.googleusercontent.com',
      '404837736422-fn2ut8ij3qua73c1d7o82uqs0qetl2ek.apps.googleusercontent.com',
      '404837736422-poa12gefddh5vs2knbsq1bivt8mej2nt.apps.googleusercontent.com',
    ]);
  } finally {
    if (prev === undefined) delete process.env.GOOGLE_CLIENT_IDS;
    else process.env.GOOGLE_CLIENT_IDS = prev;
  }
});

test('blank GOOGLE_CLIENT_IDS still uses the Android, iOS, and web defaults', () => {
  const loadConfig = require('../src/config').default;
  const prev = process.env.GOOGLE_CLIENT_IDS;
  process.env.GOOGLE_CLIENT_IDS = '   ';
  try {
    assert.equal(loadConfig().googleClientIds.length, 4);
  } finally {
    if (prev === undefined) delete process.env.GOOGLE_CLIENT_IDS;
    else process.env.GOOGLE_CLIENT_IDS = prev;
  }
});

test('rejects a Google token issued for another app', async () => {
  const v = verifier({
    google: {
      iss: 'accounts.google.com',
      aud: 'other.apps.googleusercontent.com',
      sub: 'g-1',
      email: 'player@example.com',
      email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
  });
  await assert.rejects(
    () => v.verify('google', 'aaa.bbb.ccc'),
    (error) => error instanceof UnauthorizedException,
  );
});

test('verifies an Apple identity token with the JWKS public key', async () => {
  const { privateKey, jwk } = setupKeys();
  const token = signJwt(privateKey, {
    iss: 'https://appleid.apple.com',
    aud: APPLE_AUD,
    sub: 'apple-1',
    email: 'hidden@privaterelay.appleid.com',
    email_verified: 'true',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const identity = await verifier({ appleKeys: [jwk] }).verify('apple', token);
  assert.equal(identity.provider, 'apple');
  assert.equal(identity.subject, 'apple-1');
  assert.equal(identity.email, 'hidden@privaterelay.appleid.com');
});

test('rejects a tampered Apple identity token', async () => {
  const { privateKey, jwk } = setupKeys();
  const token = signJwt(privateKey, {
    iss: 'https://appleid.apple.com',
    aud: APPLE_AUD,
    sub: 'apple-1',
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  const [h, p, s] = token.split('.');
  await assert.rejects(
    () => verifier({ appleKeys: [jwk] }).verify('apple', `${h}.${p}x.${s}`),
    (error) => error instanceof UnauthorizedException,
  );
});

function authSetup({ identity, users = [] }) {
  const playerRole = { id: 'role-player', name: 'player', isActive: true, permissions: [], ownerId: null };
  const created = [];
  const updated = [];
  const sessions = [];
  const prisma = {
    user: {
      findFirst: async ({ where }) =>
        users.find((u) => Object.entries(where).every(([k, v]) => u[k] === v)) ?? null,
      findUnique: async ({ where }) => users.find((u) => u.email === where.email) ?? null,
      findUniqueOrThrow: async ({ where }) => {
        if (where.id === playerRole.id) return playerRole;
        const user = users.find((u) => u.id === where.id);
        if (!user) throw new Error('missing');
        return user;
      },
      create: async ({ data }) => {
        const user = { id: `user-${created.length + 1}`, status: 'active', ...data };
        created.push(user);
        users.push({ ...user, role: playerRole });
        return user;
      },
      update: async ({ where, data }) => {
        const user = users.find((u) => u.id === where.id);
        Object.assign(user, data);
        updated.push({ id: where.id, data });
        const { role, ...row } = user;
        return row;
      },
    },
    role: {
      findFirstOrThrow: async () => playerRole,
      findUniqueOrThrow: async () => playerRole,
    },
    refreshSession: {
      create: async ({ data }) => {
        const session = { id: `sid-${sessions.length + 1}`, ...data };
        sessions.push(session);
        return session;
      },
      update: async () => ({}),
    },
  };
  const jwt = { signAsync: async (payload) => `jwt-${payload.sub}` };
  const config = {
    get: (key) =>
      ({
        'jwt.refreshTtl': 604800,
        'jwt.accessTtl': 900,
        'jwt.accessSecret': 'a',
        'jwt.refreshSecret': 'b',
        jwt: { refreshTtl: 604800, accessTtl: 900, accessSecret: 'a', refreshSecret: 'b' },
      })[key] ?? (key.startsWith('jwt.') ? ({ refreshTtl: 604800, accessTtl: 900, accessSecret: 'a', refreshSecret: 'b' }[key.slice(4)]) : undefined),
  };
  // AuthService reads this.config.get('jwt.refreshTtl') etc.
  const nestedConfig = {
    get: (key) => {
      if (key === 'jwt.refreshTtl') return 604800;
      if (key === 'jwt.accessTtl') return 900;
      if (key === 'jwt.accessSecret') return 'access-secret';
      if (key === 'jwt.refreshSecret') return 'refresh-secret';
      return undefined;
    },
  };
  const social = { verify: async () => identity };
  const referrals = { handleSignupReferral: async () => ({ status: 'none', promo: null }) };
  const auth = new AuthService(prisma, jwt, nestedConfig, {}, referrals, social);
  return { auth, created, updated, users, playerRole };
}

test('social login creates a player from a verified Google identity', async () => {
  const { auth, created } = authSetup({
    identity: {
      provider: 'google',
      subject: 'g-1',
      email: 'new@example.com',
      emailVerified: true,
      name: 'New Player',
      picture: null,
    },
  });
  const result = await auth.socialLogin({ provider: 'google', idToken: 'token' });
  assert.equal(result.success, true);
  assert.equal(created.length, 1);
  assert.equal(created[0].email, 'new@example.com');
  assert.equal(created[0].googleId, 'g-1');
  assert.equal(created[0].authProvider, 'google');
  assert.equal(result.data.accessToken, 'jwt-user-1');
  assert.equal(result.data.isComplete, false);
});

test('social login links Google to an existing OTP player by email', async () => {
  const existing = {
    id: 'player-1',
    email: 'player@example.com',
    name: 'Ali',
    phone: '03001234567',
    city: 'Lahore',
    avatarUrl: null,
    googleId: null,
    appleId: null,
    authProvider: 'otp',
    status: 'active',
    roleId: 'role-player',
    role: { id: 'role-player', name: 'player', isActive: true, permissions: [], ownerId: null },
  };
  const { auth, updated } = authSetup({
    identity: {
      provider: 'google',
      subject: 'g-9',
      email: 'player@example.com',
      emailVerified: true,
      name: 'Ali G',
      picture: null,
    },
    users: [existing],
  });
  const result = await auth.socialLogin({ provider: 'google', idToken: 'token' });
  assert.equal(result.data.user.id, 'player-1');
  assert.equal(result.data.isComplete, true);
  assert.equal(updated[0].data.googleId, 'g-9');
  assert.equal(updated[0].data.authProvider, 'google');
});

test('social login refuses staff accounts', async () => {
  const owner = {
    id: 'owner-1',
    email: 'owner@example.com',
    status: 'active',
    googleId: null,
    role: { name: 'owner' },
  };
  const { auth } = authSetup({
    identity: {
      provider: 'google',
      subject: 'g-o',
      email: 'owner@example.com',
      emailVerified: true,
      name: 'Owner',
      picture: null,
    },
    users: [owner],
  });
  await assert.rejects(
    () => auth.socialLogin({ provider: 'google', idToken: 'token' }),
    (error) => error instanceof ForbiddenException,
  );
});

test('Apple without email cannot create a new account', async () => {
  const { auth } = authSetup({
    identity: {
      provider: 'apple',
      subject: 'apple-new',
      email: null,
      emailVerified: true,
      name: null,
      picture: null,
    },
  });
  await assert.rejects(
    () => auth.socialLogin({ provider: 'apple', idToken: 'token' }),
    (error) => error instanceof BadRequestException,
  );
});

test('Apple returning users match on appleId when email is omitted', async () => {
  const existing = {
    id: 'player-a',
    email: 'relay@privaterelay.appleid.com',
    name: 'Sam',
    phone: '03001112222',
    city: null,
    avatarUrl: null,
    googleId: null,
    appleId: 'apple-1',
    authProvider: 'apple',
    status: 'active',
    roleId: 'role-player',
    role: { id: 'role-player', name: 'player', isActive: true, permissions: [], ownerId: null },
  };
  const { auth, created } = authSetup({
    identity: {
      provider: 'apple',
      subject: 'apple-1',
      email: null,
      emailVerified: true,
      name: null,
      picture: null,
    },
    users: [existing],
  });
  const result = await auth.socialLogin({ provider: 'apple', idToken: 'token', name: 'Sam Apple' });
  assert.equal(result.data.user.id, 'player-a');
  assert.equal(created.length, 0);
});
