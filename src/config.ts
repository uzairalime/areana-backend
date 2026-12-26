import * as Joi from 'joi';

// Round 5, D5-S31: only 'development', 'test', 'production' are
// known environments. Anything else set (staging, prod, typos) is
// production-like for every dev-vs-prod gate that consumes this
// helper; unset stays dev (the laptop case).
export function isProdLikeEnv(nodeEnv: string | undefined): boolean {
  return (
    nodeEnv === 'production' ||
    (nodeEnv !== undefined && !['development', 'test', 'production'].includes(nodeEnv))
  );
}

const GOOGLE_ANDROID_CLIENT_ID =
  '404837736422-q2c7hr5bm655qql40m2kgfq5lkf9bcbh.apps.googleusercontent.com';
const GOOGLE_IOS_CLIENT_ID =
  '404837736422-nhs8s9781o6e9m8151inncnhuqpgs9is.apps.googleusercontent.com';
const GOOGLE_WEB_CLIENT_ID =
  '404837736422-fn2ut8ij3qua73c1d7o82uqs0qetl2ek.apps.googleusercontent.com';
const GOOGLE_STAGING_WEB_CLIENT_ID =
  '404837736422-poa12gefddh5vs2knbsq1bivt8mej2nt.apps.googleusercontent.com';
const DEFAULT_GOOGLE_CLIENT_IDS = [
  GOOGLE_ANDROID_CLIENT_ID,
  GOOGLE_IOS_CLIENT_ID,
  GOOGLE_WEB_CLIENT_ID,
  GOOGLE_STAGING_WEB_CLIENT_ID,
].join(',');
const DEFAULT_APPLE_CLIENT_IDS =
  'com.zorixsolutions.arana,com.zorixsolutions.arana.dev,pk.sportivo.web';

export const validationSchema = Joi.object({
  PORT: Joi.number().default(3000),
  TZ: Joi.string().default('Asia/Karachi'),
  CORS_ORIGIN: Joi.string().default('*'),
  DATABASE_URL: Joi.string().required(),
  JWT_ACCESS_SECRET: Joi.string().required(),
  JWT_REFRESH_SECRET: Joi.string().required(),
  JWT_ACCESS_TTL: Joi.number().default(900),
  JWT_REFRESH_TTL: Joi.number().default(604800),
  SMTP_HOST: Joi.string().default('localhost'),
  SMTP_PORT: Joi.number().default(1025),
  SMTP_USER: Joi.string().allow('').default(''),
  SMTP_PASS: Joi.string().allow('').default(''),
  MAIL_FROM: Joi.string().default('Areana <no-reply@areana.pk>'),
  ADMIN_EMAIL: Joi.string().email().optional(),
  ADMIN_PASSWORD: Joi.string().optional(),
  ADMIN_NOTIFY_EMAIL: Joi.string().email().allow('').optional(),
  FCM_ENABLED: Joi.boolean().default(false),
  FCM_SERVICE_ACCOUNT: Joi.string().allow('').optional(),
  STORAGE_DRIVER: Joi.string().valid('local', 's3').default('local'),
  STORAGE_DIR: Joi.string().default('./uploads'),
  S3_BUCKET: Joi.string().allow('').optional(),
  S3_REGION: Joi.string().allow('').optional(),
  S3_ENDPOINT: Joi.string().allow('').optional(),
  S3_ACCESS_KEY: Joi.string().allow('').optional(),
  S3_SECRET_KEY: Joi.string().allow('').optional(),
  S3_PUBLIC_URL: Joi.string().allow('').optional(),
  GOOGLE_PLACES_API_KEY: Joi.string().allow('').optional(),
  GOOGLE_CLIENT_IDS: Joi.string().allow('').optional(),
  APPLE_CLIENT_IDS: Joi.string().allow('').optional(),
  // QA player only. Both must be set or the static code stays off.
  DEMO_OTP_EMAIL: Joi.string().email().allow('').optional(),
  DEMO_OTP_CODE: Joi.string().pattern(/^\d{6}$/).allow('').optional(),
});

export default () => ({
  port: parseInt(process.env.PORT ?? '3000', 10),
  // Round 4, Swagger trivial: /api/docs used to be served
  // unconditionally, including in production. SWAGGER_ENABLED defaults
  // to on outside production and off in production; set it to 'true'
  // explicitly to re-enable docs on a prod deploy (e.g. a staging box).
  // Round 5, D5-S31: an unrecognised NODE_ENV (staging, prod, a typo
  // like 'prodution') used to get DEV behaviours — Swagger served and
  // OTP codes logged in plaintext — because both gates keyed on
  // NODE_ENV === 'production' alone. Only the three known values get
  // dev behaviour now; anything else is production-like (docs off
  // unless explicitly enabled, OTP logging off). Unset stays dev:
  // local runs without NODE_ENV are the laptop case, and the boot
  // guards (main.ts) already fail those on TZ like production.
  docsEnabled:
    process.env.SWAGGER_ENABLED !== undefined
      ? process.env.SWAGGER_ENABLED === 'true'
      : !isProdLikeEnv(process.env.NODE_ENV),
  // Round 4, P-S1: CORS origins used to be matched literally and
  // untrimmed — `CORS_ORIGIN=https://player.areana.pk,
  // https://panels.areana.pk` left the second entry as
  // `" https://panels.areana.pk"`, which never matches the Origin
  // header, so a correctly-listed origin was still CORS-blocked; a
  // spaced `" *"` slipped past the boot guard (exact `includes('*')`
  // missed it) while matching nothing. Trim, strip trailing slashes,
  // drop empties — and the boot guard in main.ts now checks this
  // cleaned list, so `" *"` is caught as open.
  corsOrigin: (process.env.CORS_ORIGIN ?? '*')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o.length > 0),
  isProd: isProdLikeEnv(process.env.NODE_ENV),
  adminNotifyEmail: (process.env.ADMIN_NOTIFY_EMAIL || process.env.ADMIN_EMAIL || '').trim(),
  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET as string,
    refreshSecret: process.env.JWT_REFRESH_SECRET as string,
    accessTtl: parseInt(process.env.JWT_ACCESS_TTL ?? '900', 10),
    refreshTtl: parseInt(process.env.JWT_REFRESH_TTL ?? '604800', 10),
  },
  smtp: {
    host: process.env.SMTP_HOST ?? 'localhost',
    port: parseInt(process.env.SMTP_PORT ?? '1025', 10),
    user: process.env.SMTP_USER || undefined,
    pass: process.env.SMTP_PASS || undefined,
    from: process.env.MAIL_FROM ?? 'Areana <no-reply@areana.pk>',
  },
  fcm: {
    enabled: process.env.FCM_ENABLED === 'true',
    serviceAccount: process.env.FCM_SERVICE_ACCOUNT,
  },
  storage: {
    driver: process.env.STORAGE_DRIVER ?? 'local',
    dir: process.env.STORAGE_DIR ?? './uploads',
    s3: {
      bucket: process.env.S3_BUCKET,
      region: process.env.S3_REGION,
      endpoint: process.env.S3_ENDPOINT,
      accessKey: process.env.S3_ACCESS_KEY,
      secretKey: process.env.S3_SECRET_KEY,
      publicUrl: process.env.S3_PUBLIC_URL,
    },
  },
  googlePlacesKey: process.env.GOOGLE_PLACES_API_KEY ?? '',
  googleClientIds: csvIds(
    process.env.GOOGLE_CLIENT_IDS,
    DEFAULT_GOOGLE_CLIENT_IDS,
  ),
  appleClientIds: csvIds(
    process.env.APPLE_CLIENT_IDS,
    DEFAULT_APPLE_CLIENT_IDS,
  ),
});

function csvIds(value: string | undefined, fallback = ''): string[] {
  const source = value?.trim() ? value : fallback;
  return source
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
}
