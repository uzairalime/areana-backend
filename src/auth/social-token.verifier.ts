import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createPublicKey,
  createVerify,
  type JsonWebKey as CryptoJwk,
} from 'crypto';

export type SocialProvider = 'google' | 'apple';

export type SocialIdentity = {
  provider: SocialProvider;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
};

type JsonMap = Record<string, unknown>;
type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

const TOKEN_TIMEOUT_MS = 8_000;
const JWKS_TTL_MS = 60 * 60 * 1000;
const CLOCK_SKEW_S = 60;
const GOOGLE_ISSUERS = new Set([
  'accounts.google.com',
  'https://accounts.google.com',
]);
const APPLE_ISSUER = 'https://appleid.apple.com';

@Injectable()
export class SocialTokenVerifier {
  private appleKeys: { fetchedAt: number; keys: JsonMap[] } | null = null;
  private fetchImpl: FetchLike = fetch as FetchLike;

  constructor(private config: ConfigService) {}

  /** Test-only HTTP stub. Nest must not inject a second constructor arg. */
  withFetch(fetchImpl: FetchLike) {
    this.fetchImpl = fetchImpl;
    return this;
  }

  async verify(provider: SocialProvider, idToken: string): Promise<SocialIdentity> {
    const token = idToken.trim();
    if (!token || token.split('.').length !== 3) {
      throw new UnauthorizedException('Invalid social token');
    }
    return provider === 'google'
      ? this.verifyGoogle(token)
      : this.verifyApple(token);
  }

  private async verifyGoogle(idToken: string): Promise<SocialIdentity> {
    const audiences = this.config.get<string[]>('googleClientIds') ?? [];
    if (audiences.length === 0) {
      throw new ServiceUnavailableException('Google Sign-In is not configured');
    }
    const payload = await this.getJson(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
    );
    if (typeof payload.error === 'string') {
      throw new UnauthorizedException('Google token is invalid or expired');
    }
    const iss = str(payload.iss);
    const aud = str(payload.aud);
    const sub = str(payload.sub);
    const email = str(payload.email)?.toLowerCase() ?? null;
    if (!iss || !GOOGLE_ISSUERS.has(iss) || !sub) {
      throw new UnauthorizedException('Google token is invalid or expired');
    }
    if (!audiences.includes(aud ?? '')) {
      throw new UnauthorizedException('Google token is not for this app');
    }
    this.assertExpiry(payload.exp);
    return {
      provider: 'google',
      subject: sub,
      email,
      emailVerified: isTruthy(payload.email_verified),
      name: str(payload.name),
      picture: str(payload.picture),
    };
  }

  private async verifyApple(idToken: string): Promise<SocialIdentity> {
    const audiences = this.config.get<string[]>('appleClientIds') ?? [];
    if (audiences.length === 0) {
      throw new ServiceUnavailableException('Apple Sign-In is not configured');
    }
    const { header, payload, signed, signature } = decodeJwt(idToken);
    if (str(header.alg) !== 'RS256' || !str(header.kid)) {
      throw new UnauthorizedException('Apple token is invalid or expired');
    }
    const key = await this.appleKey(str(header.kid)!);
    const publicKey = createPublicKey({ key: key as CryptoJwk, format: 'jwk' });
    const verifier = createVerify('RSA-SHA256');
    verifier.update(signed);
    verifier.end();
    if (!verifier.verify(publicKey, signature)) {
      throw new UnauthorizedException('Apple token is invalid or expired');
    }
    const iss = str(payload.iss);
    const aud = str(payload.aud);
    const sub = str(payload.sub);
    if (iss !== APPLE_ISSUER || !sub) {
      throw new UnauthorizedException('Apple token is invalid or expired');
    }
    if (!audiences.includes(aud ?? '')) {
      throw new UnauthorizedException('Apple token is not for this app');
    }
    this.assertExpiry(payload.exp);
    return {
      provider: 'apple',
      subject: sub,
      email: str(payload.email)?.toLowerCase() ?? null,
      emailVerified: isTruthy(payload.email_verified),
      name: null,
      picture: null,
    };
  }

  private async appleKey(kid: string): Promise<CryptoJwk> {
    const now = Date.now();
    if (!this.appleKeys || now - this.appleKeys.fetchedAt > JWKS_TTL_MS) {
      const body = await this.getJson('https://appleid.apple.com/auth/keys');
      const keys = Array.isArray(body.keys) ? body.keys : [];
      this.appleKeys = {
        fetchedAt: now,
        keys: keys.filter((k): k is JsonMap => !!k && typeof k === 'object'),
      };
    }
    const jwk = this.appleKeys.keys.find((k) => str(k.kid) === kid);
    if (!jwk) {
      throw new UnauthorizedException('Apple token is invalid or expired');
    }
    return jwk as CryptoJwk;
  }

  private assertExpiry(exp: unknown) {
    const expires = Number(exp);
    if (!Number.isFinite(expires) || expires + CLOCK_SKEW_S < Date.now() / 1000) {
      throw new UnauthorizedException('Social token is invalid or expired');
    }
  }

  private async getJson(url: string): Promise<JsonMap> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(url, { signal: controller.signal });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (typeof body === 'object' && body && 'error' in body) {
          return body as JsonMap;
        }
        throw new UnauthorizedException('Social token is invalid or expired');
      }
      return body && typeof body === 'object' ? (body as JsonMap) : {};
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new ServiceUnavailableException(
        'Could not verify the social login. Please try again.',
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

function decodeJwt(token: string): {
  header: JsonMap;
  payload: JsonMap;
  signed: string;
  signature: Buffer;
} {
  const [h, p, s] = token.split('.');
  return {
    header: jsonB64(h),
    payload: jsonB64(p),
    signed: `${h}.${p}`,
    signature: Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'),
  };
}

function jsonB64(part: string): JsonMap {
  const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString(
    'utf8',
  );
  try {
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new UnauthorizedException('Invalid social token');
  }
}

function str(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isTruthy(value: unknown): boolean {
  return value === true || value === 'true';
}
