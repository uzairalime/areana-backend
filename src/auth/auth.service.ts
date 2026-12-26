import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, Role, User, UserStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import { PrismaService } from '../common/prisma';
import { MailDeliveryDelayedError, MailService } from './mail.service';
import { ReferralsService } from '../promos/referrals.service';
import { parseSettingInt } from '../common/settings.util';
import { isProfileCompleted } from '../common/user-profile';
import {
  CompleteProfileDto,
  OwnerRegisterDto,
  ShopRegisterDto,
  RefreshDto,
  RequestOtpDto,
  SocialLoginDto,
  StaffLoginDto,
  VerifyOtpDto,
} from './dto';
import { SocialTokenVerifier } from './social-token.verifier';

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_HOUR = 5;
const OTP_IP_MAX_PER_HOUR = 30;
// Round 5, P5-S7: grace window for a lost-response rotation replay.
// A refresh that rotated server-side but whose response was lost to a
// network drop looks exactly like token reuse on retry — the old
// scheme revoked EVERY session for it. Within this window after the
// rotation, a replay of the just-rotated token rotates AGAIN from the
// successor session instead of killing sessions. After the window, a
// replayed old token is treated as theft (revoke-all) as before.
// Logout revocations never carry a successor, so they never qualify.
const ROTATION_GRACE_MS = 120_000;
// Round 5, P5-S53 (session/JWT boundary): the session row is created
// BEFORE the JWT is signed, so the session expires a few milliseconds
// before the JWT does — a refresh landing exactly on the boundary
// used to 401 on a token that was still valid. The JWT is the
// authoritative expiry (an expired JWT never reaches the session
// check), so a small grace here only absorbs that creation-to-sign
// skew, it never extends a dead token's life.
const SESSION_EXPIRY_GRACE_MS = 5_000;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function randomCode(prefix: string): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return `${prefix}-${s}`;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  private readonly socialTokens: SocialTokenVerifier;

  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
    private config: ConfigService,
    private mail: MailService,
    private referrals: ReferralsService,
    socialTokens?: SocialTokenVerifier,
  ) {
    this.socialTokens = socialTokens ?? new SocialTokenVerifier(config);
  }

  /**
   * Round 5, R5-20: the unlock instant for an OTP hourly cap, derived
   * from stored code history — never from the client's local history.
   * A cap clears when its OLDEST row in the last hour ages out, so
   * resetsAt is the LATEST of the email-cap and IP-cap reset instants
   * (a request succeeds only when BOTH caps are below their limit);
   * retryAfterSeconds is the whole-second wait until then. Falls back
   * to one hour from now if no qualifying row is found (defensive —
   * a cap hit implies at least one row exists).
   */
  private async otpCapReset(
    db: {
      otpCode: {
        findFirst: (args: {
          where: Record<string, unknown>;
          orderBy: { createdAt: 'asc' };
          select: { createdAt: true };
        }) => Promise<{ createdAt: Date } | null>;
      };
    },
    email: string,
    ip?: string,
  ): Promise<{ retryAfterSeconds: number; resetsAt: string }> {
    const hourAgo = new Date(Date.now() - 3600_000);
    const [emailOldest, ipOldest] = await Promise.all([
      db.otpCode.findFirst({
        where: { email, createdAt: { gte: hourAgo } },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
      ip
        ? db.otpCode.findFirst({
            where: { ip, createdAt: { gte: hourAgo } },
            orderBy: { createdAt: 'asc' },
            select: { createdAt: true },
          })
        : Promise.resolve(null),
    ]);
    const resets = [emailOldest, ipOldest]
      .filter((r): r is { createdAt: Date } => !!r)
      .map((r) => r.createdAt.getTime() + 3600_000);
    const resetMs = resets.length > 0 ? Math.max(...resets) : Date.now() + 3600_000;
    return {
      retryAfterSeconds: Math.max(0, Math.ceil((resetMs - Date.now()) / 1000)),
      resetsAt: new Date(resetMs).toISOString(),
    };
  }

  /**
   * One QA player only. Both DEMO_OTP_EMAIL and a 6-digit DEMO_OTP_CODE
   * must be set; otherwise every address keeps the normal one-time code.
   */
  private isDemoOtpAccount(email: string): boolean {
    const demoEmail = String(this.config.get('DEMO_OTP_EMAIL') ?? '')
      .toLowerCase()
      .trim();
    const demoCode = String(this.config.get('DEMO_OTP_CODE') ?? '').trim();
    return demoEmail.length > 0 && /^\d{6}$/.test(demoCode) && email === demoEmail;
  }

  private acceptsDemoOtp(email: string, code: string): boolean {
    if (!this.isDemoOtpAccount(email)) return false;
    return code.trim() === String(this.config.get('DEMO_OTP_CODE') ?? '').trim();
  }

  // --- player: passwordless email OTP ---
  async requestOtp(dto: RequestOtpDto, ip?: string) {
    const email = dto.email.toLowerCase().trim();

    // The QA player never hits SMTP or the hourly cap. The app still
    // shows the code screen; the fixed code is what verify accepts.
    if (this.isDemoOtpAccount(email)) {
      return {
        message: 'Login code sent to your email',
        expiresAt: new Date(Date.now() + OTP_TTL_MS).toISOString(),
        ttlSeconds: OTP_TTL_MS / 1000,
      };
    }

    const recent = await this.prisma.otpCode.count({
      where: { email, createdAt: { gte: new Date(Date.now() - 3600_000) } },
    });
    if (recent >= OTP_MAX_PER_HOUR) {
      // Round 5, R5-20: the 429 carries the server-computed wait +
      // unlock instant, so the client need not derive them from the
      // timestamps of codes it happened to request.
      throw new HttpException(
        {
          message: 'Too many codes requested. Try again later.',
          ...(await this.otpCapReset(this.prisma, email, ip)),
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    // Per-IP cap as well: the per-email cap alone lets one machine spray
    // codes across many addresses.
    if (ip) {
      const recentIp = await this.prisma.otpCode.count({
        where: { ip, createdAt: { gte: new Date(Date.now() - 3600_000) } },
      });
      if (recentIp >= OTP_IP_MAX_PER_HOUR) {
        throw new HttpException(
          {
            message: 'Too many codes requested. Try again later.',
            ...(await this.otpCapReset(this.prisma, email, ip)),
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    // Round 4, P-B2: the old order was invalidate predecessors, then
    // create, then send (bare, unguarded). A failed send — the default
    // behaviour when prod SMTP is forgotten, since the config defaulted
    // to localhost:1025 — destroyed the previous working code AND
    // burned the hourly cap (the failed row still counted), leaving
    // the player locked out for up to an hour through no fault of
    // their own. New order: SEND FIRST, persist only on success. A
    // failed send persists nothing, so the previous code stays live
    // and the hourly count (which counts stored rows) is untouched.
    // The single-live-code invariant is preserved by invalidating
    // predecessors immediately after a successful send, before the new
    // row is created: verify always tests the NEWEST code but
    // increments ITS attempt counter on every wrong guess, so typing
    // an old code five times used to lock the current code the user
    // never mistyped.
    const code = String(Math.floor(100000 + Math.random() * 900000));
    // Round 5, D5-S34: a slow SMTP server can accept DATA then stall
    // past the socket timeout — nodemailer aborts, but the mail may
    // already be queued, so the player receives a code no row backs.
    // That is NOT a generic failure: surface a dedicated 503 stating
    // the previous code still works (nothing was invalidated below,
    // because the persist step never ran) and that a resend is safe.
    try {
      await this.mail.sendOtp(email, code);
    } catch (e) {
      // Log SMTP diagnostics without exposing credentials or provider responses.
      const smtpError = e as { code?: string; command?: string; responseCode?: number };
      this.logger.error(
        `OTP email delivery failed via ${this.config.get('smtp.host')}:${this.config.get('smtp.port')} ` +
        `(code=${smtpError?.code ?? 'unknown'}, command=${smtpError?.command ?? 'unknown'}, ` +
        `responseCode=${smtpError?.responseCode ?? 'unknown'}). Check the SMTP server and configuration.`,
      );
      if (e instanceof MailDeliveryDelayedError) {
        throw new HttpException(
          'Mail delivery was delayed and could not be confirmed — your previous code still works, or request a new one shortly.',
          HttpStatus.SERVICE_UNAVAILABLE,
        );
      }
      throw new ServiceUnavailableException('Unable to send login code. Please try again later.');
    }
    // Round 5, P5-S52 + D5-S35: invalidate predecessors INSIDE the
    // same transaction as the create. The old sequence (invalidate,
    // then create, as separate statements) let two concurrent
    // requests interleave — B invalidates before A creates — and
    // leave two live codes, only the newest verifiable. The
    // transaction also re-checks both hourly caps, so concurrent
    // requests cannot overshoot the persisted cap either: a loser
    // aborts before invalidating anything, so its emailed code is
    // unpersisted but the previous code stays live (see the D5-S34
    // message above for the same shape). Send stays outside the
    // transaction (it cannot roll back); only the persist is atomic.
    const codeHash = await bcrypt.hash(code, 10);
    const created = await this.prisma.$transaction(async (tx) => {
        const recent = await tx.otpCode.count({
          where: { email, createdAt: { gte: new Date(Date.now() - 3600_000) } },
        });
        if (recent >= OTP_MAX_PER_HOUR) {
          throw new HttpException(
            {
              message: 'Too many codes requested. Your previous code still works — try again later.',
              ...(await this.otpCapReset(tx, email, ip)),
            },
            HttpStatus.TOO_MANY_REQUESTS,
          );
        }
        if (ip) {
          const recentIp = await tx.otpCode.count({
            where: { ip, createdAt: { gte: new Date(Date.now() - 3600_000) } },
          });
          if (recentIp >= OTP_IP_MAX_PER_HOUR) {
            throw new HttpException(
              {
                message: 'Too many codes requested. Your previous code still works — try again later.',
                ...(await this.otpCapReset(tx, email, ip)),
              },
              HttpStatus.TOO_MANY_REQUESTS,
            );
          }
        }
        await tx.otpCode.updateMany({
          where: { email, consumedAt: null },
          data: { consumedAt: new Date() },
        });
        return tx.otpCode.create({
          data: {
            email,
            codeHash,
            expiresAt: new Date(Date.now() + OTP_TTL_MS),
            ip: ip ?? undefined,
          },
        });
      });
    // Round 5, R5-27: the send response carries the code's server-side
    // expiry instant (the stored row's expiresAt, not a client-side
    // "now + 10min" guess) and the configured TTL in seconds, so
    // clients countdown from the server's clock, not the device's.
    return {
      message: 'Login code sent to your email',
      expiresAt: created.expiresAt.toISOString(),
      ttlSeconds: OTP_TTL_MS / 1000,
    };
  }

  async verifyOtp(dto: VerifyOtpDto) {
    const email = dto.email.toLowerCase().trim();
    if (this.acceptsDemoOtp(email, dto.code)) {
      const demoUser = await this.prisma.user.findUnique({ where: { email } });
      if (!demoUser || demoUser.status !== UserStatus.active) {
        throw new UnauthorizedException('Code invalid or expired');
      }
      return {
        success: true,
        message: 'OTP verified successfully',
        data: {
          ...(await this.issueTokens(demoUser)),
          welcomePromoCode: null,
          referralStatus: 'none' as const,
          expiresAt: new Date(Date.now() + OTP_TTL_MS).toISOString(),
          ttlSeconds: OTP_TTL_MS / 1000,
        },
      };
    }
    const record = await this.prisma.otpCode.findFirst({
      where: { email, consumedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    if (!record || record.attempts >= OTP_MAX_ATTEMPTS) {
      throw new UnauthorizedException('Code invalid or expired');
    }
    if (!(await bcrypt.compare(dto.code, record.codeHash))) {
      await this.prisma.otpCode.update({
        where: { id: record.id },
        data: { attempts: { increment: 1 } },
      });
      throw new UnauthorizedException('Code invalid or expired');
    }

    let user = await this.prisma.user.findUnique({ where: { email } });
    if (user && user.status !== UserStatus.active) {
      throw new ForbiddenException('This account is not active');
    }
    const isNewUser = !user;
    const name = dto.name?.trim() || null;
    const phone = dto.phone?.trim() || null;
    if (isNewUser && phone) this.validateProfilePhone(phone);
    const playerRole = isNewUser
      ? await this.prisma.role.findFirstOrThrow({ where: { name: 'player', ownerId: null } })
      : null;

    // Claim the OTP and create the account atomically. A superseded, expired,
    // blocked or replayed code must never create an account or issue tokens.
    try {
      user = await this.prisma.$transaction(async (tx) => {
        const consumed = await tx.otpCode.updateMany({
          where: {
            id: record.id,
            consumedAt: null,
            expiresAt: { gt: new Date() },
            attempts: { lt: OTP_MAX_ATTEMPTS },
          },
          data: { consumedAt: new Date() },
        });
        if (consumed.count === 0) {
          throw new UnauthorizedException('Code invalid or expired');
        }
        if (user) return user;
        return tx.user.create({
          data: {
            email,
            name,
            phone,
            city: dto.city?.trim() || null,
            roleId: playerRole.id,
            referralCode: randomCode('AREANA'),
            status: UserStatus.active,
            profileCompletedAt: name && phone ? new Date() : null,
          },
        });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('Account already created — please sign in');
      }
      throw e;
    }

    const referral = await this.signupReferral(user, dto.referralCode, isNewUser);
    return {
      success: true,
      message: 'OTP verified successfully',
      data: {
        ...(await this.issueTokens(user)),
        ...referral,
        expiresAt: record.expiresAt.toISOString(),
        ttlSeconds: OTP_TTL_MS / 1000,
      },
    };
  }

  async socialLogin(dto: SocialLoginDto) {
    const identity = await this.socialTokens.verify(dto.provider, dto.idToken);
    const email = identity.email?.toLowerCase().trim() || null;
    const name = identity.name?.trim() || dto.name?.trim() || null;
    const idField = identity.provider === 'google' ? 'googleId' : 'appleId';

    let existing = await this.prisma.user.findFirst({
      where: { [idField]: identity.subject },
      include: { role: true },
    });
    if (!existing && email) {
      existing = await this.prisma.user.findUnique({
        where: { email },
        include: { role: true },
      });
    }

    let user: User;
    let isNewUser = false;
    if (existing) {
      if (existing.status !== UserStatus.active) {
        throw new ForbiddenException('This account is not active');
      }
      if (existing.role.name !== 'player') {
        throw new ForbiddenException('This account signs in from the web panel');
      }
      const patch: Prisma.UserUpdateInput = {};
      if (!existing[idField]) patch[idField] = identity.subject;
      if (existing.authProvider !== identity.provider) {
        patch.authProvider = identity.provider;
      }
      if (!existing.avatarUrl && identity.picture) {
        patch.avatarUrl = identity.picture;
      }
      if (!existing.name && name) patch.name = name;
      user =
        Object.keys(patch).length > 0
          ? await this.prisma.user.update({
              where: { id: existing.id },
              data: patch,
            })
          : existing;
    } else {
      if (!email) {
        throw new BadRequestException(
          identity.provider === 'apple'
            ? 'Apple did not share an email. Use email login, or share email with Apple and try again.'
            : 'Google did not share an email for this account.',
        );
      }
      if (identity.provider === 'google' && !identity.emailVerified) {
        throw new UnauthorizedException('Google email is not verified');
      }
      const playerRole = await this.prisma.role.findFirstOrThrow({
        where: { name: 'player', ownerId: null },
      });
      try {
        user = await this.prisma.user.create({
          data: {
            email,
            name,
            avatarUrl: identity.picture,
            roleId: playerRole.id,
            referralCode: randomCode('AREANA'),
            status: UserStatus.active,
            authProvider: identity.provider,
            [idField]: identity.subject,
          },
        });
        isNewUser = true;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          throw new ConflictException('Account already created — please sign in');
        }
        throw e;
      }
    }

    const referral = await this.signupReferral(user, dto.referralCode, isNewUser);
    return {
      success: true,
      message: 'Signed in successfully',
      data: {
        ...(await this.issueTokens(user)),
        ...referral,
      },
    };
  }

  async completeProfile(userId: string, dto: CompleteProfileDto) {
    const name = dto.name?.trim();
    const phone = dto.phone?.trim();
    if (!name || !phone) {
      throw new BadRequestException('Name and phone are required to complete your profile');
    }
    this.validateProfilePhone(phone);
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');
    if (user.status !== UserStatus.active) {
      throw new ForbiddenException('This account is not active');
    }
    if (isProfileCompleted(user)) {
      throw new ConflictException('Profile is already completed');
    }

    // The conditional update gives only one concurrent completion the signup
    // reward. Existing accounts that clear their phone keep their original marker.
    const updated = await this.prisma.user.updateMany({
      where: {
        id: userId,
        status: UserStatus.active,
        name: user.name,
        phone: user.phone,
        profileCompletedAt: user.profileCompletedAt,
      },
      data: {
        name,
        phone,
        ...(dto.city !== undefined ? { city: dto.city?.trim() || null } : {}),
        profileCompletedAt: user.profileCompletedAt ?? new Date(),
      },
    });
    if (updated.count === 0) {
      throw new ConflictException('Profile changed — please reload and try again');
    }
    const completed = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const referral = await this.signupReferral(completed, dto.referralCode, !user.profileCompletedAt);
    const { passwordHash: _passwordHash, ...safe } = completed;
    return {
      success: true,
      message: 'Profile completed successfully',
      data: {
        isComplete: isProfileCompleted(completed),
        isProfileCompleted: isProfileCompleted(completed),
        user: {
          ...safe,
          profileImage: completed.avatarUrl,
          provider: completed.authProvider,
        },
        ...referral,
      },
    };
  }

  private validateProfilePhone(phone: string) {
    if (!/^\+?[0-9\s\-()]+$/.test(phone) || !/\d/.test(phone)) {
      throw new BadRequestException('Phone number is not valid');
    }
  }

  private async signupReferral(user: User, code: string | undefined, eligible: boolean) {
    let referralStatus: 'none' | 'applied' | 'self' | 'invalid' | 'failed' = 'none';
    let welcomePromoCode: string | null = null;
    if (code?.trim()) {
      if (eligible) {
        const result = await this.referrals.handleSignupReferral(user.id, code);
        referralStatus = result.status;
        welcomePromoCode = result.promo?.code ?? null;
      } else {
        const referrer = await this.prisma.user.findFirst({
          where: { referralCode: code.toUpperCase().trim() },
        });
        referralStatus = !referrer ? 'invalid' : referrer.id === user.id ? 'self' : 'failed';
      }
    }
    return { welcomePromoCode, referralStatus };
  }

  /**
   * Round 5, R5-8: the caller's live refresh sessions (unrevoked,
   * unexpired), newest first. The session `id` is the identifier the
   * panel shows; the token hash is NEVER returned (it is a credential
   * equivalent). `lastUsedAt` is null by design: access tokens are
   * stateless JWTs, so a session is only touched at creation and at
   * rotation — there is no per-request "last used" timestamp to
   * report, and inventing one from createdAt would be a lie.
   * `isCurrent` cannot be determined from an access token either
   * (only refresh tokens carry the session id), so it is omitted.
   */
  async listSessions(userId: string) {
    const rows = await this.prisma.refreshSession.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, expiresAt: true },
    });
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      lastUsedAt: null as string | null,
      revoked: false,
    }));
  }

  /**
   * Round 5, R5-8: revoke EVERY refresh session of the caller plus
   * every device (push) token — the session-level equivalent of the
   * existing device-token revoke-all. Note the stateless caveat
   * shared with single logout: already-issued ACCESS tokens stay
   * valid until they expire (they carry no server-side state to
   * revoke); only refreshes and pushes stop immediately.
   */
  async logoutAll(userId: string) {
    const [sessions, deviceTokens] = await Promise.all([
      this.prisma.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
      this.prisma.deviceToken.deleteMany({ where: { userId } }),
    ]);
    return {
      revokedSessions: sessions.count,
      revokedDeviceTokens: deviceTokens.count,
    };
  }

  async refresh(dto: RefreshDto) {
    let payload: { sub: string; sid?: string };
    try {
      payload = await this.jwt.verifyAsync(dto.refreshToken, {
        secret: this.config.get('jwt.refreshSecret'),
      });
    } catch {
      throw new UnauthorizedException('Invalid refresh token');
    }
    const user = await this.prisma.user.findUnique({ where: { id: payload.sub } });
    if (!user || user.status !== UserStatus.active) {
      throw new UnauthorizedException('Invalid refresh token');
    }
    // Session-backed rotation: the presented token must be the live,
    // unrevoked session token.
    const session = payload.sid
      ? await this.prisma.refreshSession.findUnique({ where: { id: payload.sid } })
      : null;
    const now = new Date();
    const presentedHash = hashToken(dto.refreshToken);
    const sessionNotExpired = (s: { expiresAt: Date }) =>
      s.expiresAt.getTime() + SESSION_EXPIRY_GRACE_MS > now.getTime();
    const isLive =
      !!session &&
      session.userId === user.id &&
      !session.revokedAt &&
      sessionNotExpired(session) &&
      session.tokenHash === presentedHash;
    if (isLive) {
      return this.rotateTokens(user, session.id);
    }
    // Lost-response replay (Round 5, P5-S7): the first refresh rotated
    // server-side but its response never reached the client, so the
    // client retries with the now-revoked old token. If that token
    // matches the revoked session, the session was revoked BY A
    // ROTATION (replacedById set — logouts never set it), the rotation
    // is within the grace window, and the successor session is still
    // live, this is a retry of the same rotation, not theft: rotate
    // again from the successor instead of revoking every session.
    if (
      session &&
      session.userId === user.id &&
      session.tokenHash === presentedHash &&
      session.revokedAt &&
      session.replacedById &&
      now.getTime() - session.revokedAt.getTime() <= ROTATION_GRACE_MS
    ) {
      const successor = await this.prisma.refreshSession.findUnique({
        where: { id: session.replacedById },
      });
      if (
        successor &&
        successor.userId === user.id &&
        !successor.revokedAt &&
        sessionNotExpired(successor)
      ) {
        return this.rotateTokens(user, successor.id);
      }
    }
    // Round 5, P5-S53: revoke-all fires ONLY on a genuine reuse
    // signal — the presented token's hash does not match the stored
    // hash for its session (a token that is not the session's current
    // token being replayed). An expired session, a logged-out session
    // (revoked, no successor), or an old rotated token replayed
    // outside the grace window gets a plain 401 and revokes nothing:
    // those are stale tokens, not theft evidence, and the old
    // revoke-everything path logged innocent users out of every
    // device for exactly those cases. ('pending' is excluded: a
    // session whose hash was never stored after signing has no
    // current token to mismatch against.)
    if (
      session &&
      session.userId === user.id &&
      session.tokenHash !== presentedHash &&
      session.tokenHash !== 'pending'
    ) {
      await this.prisma.refreshSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    throw new UnauthorizedException('Invalid refresh token');
  }

  /** Revokes the session behind a refresh token (best-effort, idempotent). */
  /**
   * Password rotation for panel accounts: verify the current password,
   * store the new hash, and revoke EVERY refresh session — a changed
   * password must log the account out everywhere, including here.
   */
  async changePassword(
    userId: string,
    dto: { currentPassword: string; newPassword: string },
  ) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.passwordHash) {
      throw new BadRequestException(
        'This account signs in with email codes — there is no password to change',
      );
    }
    const ok = await bcrypt.compare(dto.currentPassword, user.passwordHash);
    if (!ok) throw new BadRequestException('Current password is incorrect');
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(dto.newPassword, 10) },
    });
    await this.prisma.refreshSession.deleteMany({ where: { userId } });
    // Round 4, P-S9: password change promises "log the account out
    // everywhere" — device tokens are a push channel, not a session,
    // so they used to survive and keep delivering booking notices to
    // a device whose credentials were just rotated. Revoke them with
    // the sessions.
    await this.prisma.deviceToken.deleteMany({ where: { userId } });
    return { message: 'Password changed — please sign in again' };
  }

  async logout(refreshToken: string, deviceToken?: string) {
    try {
      const payload = await this.jwt.verifyAsync<{ sub: string; sid?: string }>(
        refreshToken,
        { secret: this.config.get('jwt.refreshSecret'), ignoreExpiration: true },
      );
      if (payload.sid) {
        await this.prisma.refreshSession.updateMany({
          where: { id: payload.sid, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      // Round 4, P-S9: sign-out on a device also revokes that
      // device's push token (when the client passes it), so a
      // shared/sold device stops receiving booking notices.
      if (deviceToken) {
        await this.prisma.deviceToken.deleteMany({
          where: { token: deviceToken, userId: payload.sub },
        });
      }
    } catch {
      /* an unverifiable token has no live session to revoke */
    }
    return { ok: true };
  }

  // --- owner self-registration (needs super admin approval) ---
  async ownerRegister(dto: OwnerRegisterDto) {
    const email = dto.email.toLowerCase().trim();
    const exists = await this.prisma.user.findUnique({ where: { email } });
    if (exists) throw new ConflictException('Email already registered');

    const ownerRole = await this.prisma.role.findFirstOrThrow({ where: { name: 'owner', ownerId: null } });
    const user = await this.prisma.user.create({
      data: {
        email,
        name: dto.name,
        phone: dto.phone,
        passwordHash: await bcrypt.hash(dto.password, 10),
        roleId: ownerRole.id,
        status: UserStatus.pending,
        ownerArenaName: dto.arenaName?.trim() || null,
        ownerCourts: (dto.courts ?? [])
          .map((court) => ({ name: court.name.trim(), sport: court.sport.trim() }))
          .filter((court) => court.name && court.sport),
      },
    });
    void this.notifyOwnerApplication(user.name ?? dto.name, user.email, dto.phone).catch((e) => {
      this.logger.warn(`Owner application email failed: ${(e as Error).message}`);
    });
    return { message: 'Owner account created. Waiting for admin approval.', userId: user.id };
  }

  private async notifyOwnerApplication(name: string, email: string, phone?: string) {
    const applicant = (name ?? '').trim() || 'there';
    await this.mail.sendMail(
      email,
      'We got your Sportivo application',
      [
        `Thank you, ${applicant}!`,
        '',
        'Your owner account has been created and is waiting for approval.',
        'We approve new accounts within one working day. We will email you here as soon as it is done.',
      ].join('\n'),
    );
    const admin = this.config.get<string>('adminNotifyEmail');
    if (!admin) {
      this.logger.warn('ADMIN_NOTIFY_EMAIL/ADMIN_EMAIL unset — admin was not emailed about a new owner application');
      return;
    }
    await this.mail.sendMail(
      admin,
      `New arena owner application: ${applicant}`,
      [
        'New owner application',
        '',
        `Name: ${applicant}`,
        `Email: ${email}`,
        `Phone: ${(phone ?? '').trim() || '—'}`,
        'Open the admin panel, then Approvals, to approve or reject it.',
      ].join('\n'),
    );
  }

  /** Shop signup. Pending until an admin approves. Billing starts on approval, not here. */
  async shopRegister(dto: ShopRegisterDto) {
    const email = dto.email.toLowerCase().trim();
    const exists = await this.prisma.user.findUnique({ where: { email } });
    if (exists) throw new ConflictException('Email already registered');
    const role = await this.prisma.role.findFirst({ where: { name: 'shop_owner', ownerId: null } });
    if (!role) throw new ConflictException('Shop signup is not available yet');
    const user = await this.prisma.user.create({
      data: {
        email,
        name: dto.name.trim(),
        phone: dto.phone?.trim(),
        passwordHash: await bcrypt.hash(dto.password, 10),
        roleId: role.id,
        status: UserStatus.pending,
        ownedShop: {
          create: {
            name: dto.shopName.trim(),
            city: dto.city?.trim() ?? '',
            phone: dto.phone?.trim() ?? '',
          },
        },
      },
    });
    return { message: 'Shop account created. Waiting for admin approval.', userId: user.id };
  }

  // --- staff login: owner / staff / super_admin (web panels) ---
  async staffLogin(dto: StaffLoginDto) {
    const email = dto.email.toLowerCase().trim();
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { role: true },
    });
    const valid = user?.passwordHash && (await bcrypt.compare(dto.password, user.passwordHash));
    if (!valid) throw new UnauthorizedException('Invalid credentials');
    if (user.role.name === 'player') {
      throw new ForbiddenException('Players log in from the mobile app');
    }
    if (user.status !== UserStatus.active) {
      throw new ForbiddenException('Account is pending approval or suspended');
    }
    return this.issueTokens(user);
  }

  async me(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { role: true },
    });
    if (!user) throw new UnauthorizedException('User not found');
    const { passwordHash: _ph, ...safe } = user;
    // Round 5, R5-15: the strike limit is player-readable here (and
    // on GET /users/me) — no admin rights needed. Same validated
    // parse as the strike paths (default 3, min 1).
    const limit = parseSettingInt(
      (await this.prisma.setting.findUnique({ where: { key: 'noShowStrikeLimit' } }))?.value,
      3,
      1,
    );
    return {
      ...safe,
      profileImage: user.avatarUrl,
      provider: user.authProvider,
      isProfileCompleted: isProfileCompleted(user),
      noShowStrikeLimit: limit,
    };
  }

  // Round 5, D5-S36: the login response must carry the SAME
  // filtered permissions jwt.strategy applies per request — disabled
  // roles zeroed, cross-owner arena roles zeroed unless the holder
  // staffs one of that owner's venues. Returning raw
  // role.permissions here used to show panel buttons that every
  // subsequent request 403'd on.
  private async filteredPermissions(
    user: User,
    role: Pick<Role, 'isActive' | 'permissions' | 'ownerId'>,
  ): Promise<string[]> {
    let permissions = role.isActive ? role.permissions : [];
    if (role.ownerId && role.ownerId !== user.id) {
      const staffsOwnersVenue = await this.prisma.venueStaff.findFirst({
        where: { userId: user.id, venue: { ownerId: role.ownerId } },
      });
      if (!staffsOwnersVenue) permissions = [];
    }
    return permissions;
  }

  private async issueTokens(user: User) {
    const role = await this.prisma.role.findUniqueOrThrow({ where: { id: user.roleId } });
    const refreshTtl: number = this.config.get('jwt.refreshTtl');
    const session = await this.prisma.refreshSession.create({
      data: {
        userId: user.id,
        tokenHash: 'pending',
        expiresAt: new Date(Date.now() + refreshTtl * 1000),
      },
    });
    const tokens = await this.signTokens(user, role.name, session.id);
    return this.playerSession(user, role, tokens);
  }

  /** Sign access + refresh tokens for an already-created session row, then store the refresh hash. */
  private async signTokens(user: User, roleName: string, sessionId: string) {
    const payload = { sub: user.id, email: user.email, roleId: user.roleId, roleName };
    const refreshTtl: number = this.config.get('jwt.refreshTtl');
    const [accessToken, refreshToken] = await Promise.all([
      this.jwt.signAsync(payload, {
        secret: this.config.get('jwt.accessSecret'),
        expiresIn: this.config.get('jwt.accessTtl'),
      }),
      this.jwt.signAsync(
        { ...payload, sid: sessionId },
        {
          secret: this.config.get('jwt.refreshSecret'),
          expiresIn: refreshTtl,
        },
      ),
    ]);
    await this.prisma.refreshSession.update({
      where: { id: sessionId },
      data: { tokenHash: hashToken(refreshToken) },
    });
    return { accessToken, refreshToken };
  }

  /**
   * Rotate a session: create the successor and revoke the predecessor
   * WITH the link (replacedById) in ONE transaction, then sign. The
   * link is what lets a lost-response retry prove it is a retry of
   * this exact rotation (Round 5, P5-S7) instead of theft.
   */
  private async rotateTokens(user: User, fromSessionId: string) {
    const role = await this.prisma.role.findUniqueOrThrow({ where: { id: user.roleId } });
    const refreshTtl: number = this.config.get('jwt.refreshTtl');
    const session = await this.prisma.$transaction(async (tx) => {
      const ns = await tx.refreshSession.create({
        data: {
          userId: user.id,
          tokenHash: 'pending',
          expiresAt: new Date(Date.now() + refreshTtl * 1000),
        },
      });
      await tx.refreshSession.update({
        where: { id: fromSessionId },
        data: { revokedAt: new Date(), replacedById: ns.id },
      });
      return ns;
    });
    const tokens = await this.signTokens(user, role.name, session.id);
    return this.playerSession(user, role, tokens);
  }

  /** Player verify/refresh body. `isComplete` is the mobile routing flag. */
  private async playerSession(
    user: User,
    role: Role,
    tokens: { accessToken: string; refreshToken: string },
  ) {
    const isComplete = isProfileCompleted(user);
    const permissions = await this.filteredPermissions(user, role);
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      isComplete,
      isProfileCompleted: isComplete,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        phone: user.phone,
        city: user.city,
        profileImage: user.avatarUrl,
        avatarUrl: user.avatarUrl,
        provider: user.authProvider,
        isComplete,
        isProfileCompleted: isComplete,
        role: role.name,
        permissions,
      },
    };
  }
}
