import { z } from 'zod';

export const STELLAR_PUBLIC_KEY = /^G[A-Z2-7]{55}$/;

export const stellarPublicKeySchema = z
  .string()
  .trim()
  .regex(STELLAR_PUBLIC_KEY, 'Invalid Stellar public key');

export const authChallengeSchema = z.object({
  publicKey: stellarPublicKeySchema,
});
export type AuthChallengeInput = z.infer<typeof authChallengeSchema>;

/**
 * The client signs `nonce` with the secret key for `publicKey`, either as a
 * SEP-53 message (wallets) or as raw UTF-8 bytes (scripts), and sends the
 * base64-encoded ed25519 signature.
 */
export const authVerifySchema = z.object({
  publicKey: stellarPublicKeySchema,
  nonce: z.string().min(16).max(128),
  signature: z.string().min(1).max(256),
});
export type AuthVerifyInput = z.infer<typeof authVerifySchema>;

export interface AuthChallenge {
  nonce: string;
  expiresAt: string;
}

export interface AuthToken {
  token: string;
  publicKey: string;
  role: 'investor' | 'operator';
  expiresAt: string;
}
