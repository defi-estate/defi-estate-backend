import { z } from 'zod';
import { stellarPublicKeySchema } from './auth';

const I128_MAX = (1n << 127n) - 1n;
const AMOUNT_PATTERN = /^[1-9]\d{0,38}$/;

/** Positive integer amount in the token's smallest unit, sent as a string to keep i128 precision. */
const positiveAmountSchema = z
  .string()
  .trim()
  .regex(AMOUNT_PATTERN, 'Amount must be a positive integer string')
  // zod still runs refinements after a failed regex, so re-check before BigInt().
  .refine(
    (value) => !AMOUNT_PATTERN.test(value) || BigInt(value) <= I128_MAX,
    'Amount exceeds the i128 maximum',
  );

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
