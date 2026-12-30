import { createHash, randomBytes } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { SignJWT, jwtVerify } from 'jose';
import type { AuthChallenge, AuthToken, AuthVerifyInput } from '../shared';
import { HttpError } from '../lib/errors';
import type { UserRepository, UserRole } from '../repositories/UserRepository';

export interface AuthUser {
  publicKey: string;
  role: UserRole;
}

export interface AuthServiceOptions {
  users: UserRepository;
  jwtSecret: string;
  tokenTtlSeconds?: number;
  challengeTtlMs?: number;
  /** Upper bound on outstanding challenges, so unauthenticated callers cannot grow memory without limit. */
  maxPendingChallenges?: number;
  now?: () => number;
}

interface PendingChallenge {
  publicKey: string;
  expiresAt: number;
}

const ISSUER = 'defi-estate-api';
const unauthorized = (message: string) => new HttpError(401, 'UNAUTHORIZED', message);

/**
 * Wallet sign-in: the API hands out a single-use nonce, the wallet signs it
 * with its Stellar secret key, and a valid signature is exchanged for a JWT.
 */
export class AuthService {
  private readonly users: UserRepository;
  private readonly secret: Uint8Array;
  private readonly tokenTtlSeconds: number;
  private readonly challengeTtlMs: number;
  private readonly maxPendingChallenges: number;
  private readonly now: () => number;
  private readonly challenges = new Map<string, PendingChallenge>();

  constructor(options: AuthServiceOptions) {
    if (options.jwtSecret.length < 32) {
      throw new Error('JWT secret must be at least 32 characters long');
    }
    this.users = options.users;
    this.secret = new TextEncoder().encode(options.jwtSecret);
    this.tokenTtlSeconds = options.tokenTtlSeconds ?? 24 * 60 * 60;
    this.challengeTtlMs = options.challengeTtlMs ?? 5 * 60 * 1000;
    this.maxPendingChallenges = options.maxPendingChallenges ?? 10_000;
    this.now = options.now ?? Date.now;
  }

  createChallenge(publicKey: string): AuthChallenge {
    assertPublicKey(publicKey);
    const now = this.now();
    this.pruneExpired(now);
    if (this.challenges.size >= this.maxPendingChallenges) {
      throw new HttpError(503, 'AUTH_BUSY', 'Too many pending sign-in challenges, retry shortly');
    }
    const nonce = randomBytes(32).toString('hex');
    const expiresAt = now + this.challengeTtlMs;
    this.challenges.set(nonce, { publicKey, expiresAt });
    return { nonce, expiresAt: new Date(expiresAt).toISOString() };
  }

  async verify({ publicKey, nonce, signature }: AuthVerifyInput): Promise<AuthToken> {
    const pending = this.challenges.get(nonce);
    // Single use: a nonce is consumed by the first verify attempt, right or wrong.
    this.challenges.delete(nonce);

    if (!pending || pending.publicKey !== publicKey) {
      throw unauthorized('Unknown or already used challenge');
    }
    if (pending.expiresAt <= this.now()) {
      throw unauthorized('Challenge expired');
    }
    if (!verifySignature(publicKey, nonce, signature)) {
      throw unauthorized('Invalid signature');
    }

    const user = await this.users.ensure(publicKey);
    const expiresAt = Math.floor(this.now() / 1000) + this.tokenTtlSeconds;
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(publicKey)
      .setIssuer(ISSUER)
      .setIssuedAt(Math.floor(this.now() / 1000))
      .setExpirationTime(expiresAt)
      .sign(this.secret);

    return {
      token,
      publicKey,
      role: user.role,
      expiresAt: new Date(expiresAt * 1000).toISOString(),
    };
  }

  /** Resolves an `Authorization` header to the current user, or null when absent or invalid. */
  async authenticate(authorization: string | null | undefined): Promise<AuthUser | null> {
    const token = extractBearer(authorization);
    if (!token) return null;
    try {
      const { payload } = await jwtVerify(token, this.secret, {
        issuer: ISSUER,
        algorithms: ['HS256'],
        currentDate: new Date(this.now()),
      });
      if (typeof payload.sub !== 'string') return null;
      const user = await this.users.findByPublicKey(payload.sub);
      return user ? { publicKey: user.publicKey, role: user.role } : null;
    } catch {
      return null;
    }
  }

  private pruneExpired(now: number): void {
    for (const [nonce, entry] of this.challenges) {
      if (entry.expiresAt <= now) this.challenges.delete(nonce);
    }
  }
}

function extractBearer(header: string | null | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) return null;
  return token;
}

function assertPublicKey(publicKey: string): void {
  try {
    Keypair.fromPublicKey(publicKey);
  } catch {
    throw new HttpError(400, 'VALIDATION_ERROR', 'Invalid Stellar public key');
  }
}

/** Prefix wallets prepend before hashing and signing a message (SEP-53). */
const SEP53_PREFIX = 'Stellar Signed Message:\n';

/**
 * Accepts a signature over the raw nonce bytes (scripts using a Keypair) or over
 * the SEP-53 hash of the nonce, which is what `signMessage` in Freighter and other
 * wallets produces. Both prove control of the key.
 */
export function verifySignature(publicKey: string, message: string, signature: string): boolean {
  try {
    const keypair = Keypair.fromPublicKey(publicKey);
    const bytes = Buffer.from(message, 'utf8');
    const signatureBytes = Buffer.from(signature, 'base64');
    const sep53Hash = createHash('sha256').update(SEP53_PREFIX).update(bytes).digest();
    return keypair.verify(bytes, signatureBytes) || keypair.verify(sep53Hash, signatureBytes);
  } catch {
    return false;
  }
}
