import { z } from 'zod';
import { KYC_DECISIONS, KYC_STATUSES } from '../types/kyc';

export const kycReviewSchema = z.object({
  status: z.enum(KYC_DECISIONS),
  notes: z.string().trim().max(2000).nullable().default(null),
});
export type KycReviewInput = z.infer<typeof kycReviewSchema>;

export const kycListQuerySchema = z.object({
  status: z.enum(KYC_STATUSES).default('pending'),
});
export type KycListQuery = z.infer<typeof kycListQuerySchema>;
