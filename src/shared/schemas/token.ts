import { z } from 'zod';
import { stellarPublicKeySchema } from './auth';

/** Positive integer amount in the token's smallest unit, sent as a string to keep i128 precision. */
const positiveAmountSchema = z
  .string()
  .trim()
  .regex(/^[1-9]\d{0,37}$/, 'Amount must be a positive integer string');

export const whitelistSchema = z.object({
  walletAddress: stellarPublicKeySchema,
});
export type WhitelistInput = z.infer<typeof whitelistSchema>;

export const mintSchema = z.object({
  walletAddress: stellarPublicKeySchema,
  amount: positiveAmountSchema,
});
export type MintInput = z.infer<typeof mintSchema>;

export const createDistributionSchema = z.object({
  /** Billing period the yield covers, e.g. "2026-11". */
  period: z
    .string()
    .trim()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use a YYYY-MM period'),
  grossAmount: positiveAmountSchema,
  snapshotLedger: z.number().int().positive(),
});
export type CreateDistributionInput = z.infer<typeof createDistributionSchema>;
