export const KYC_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];

export const KYC_DECISIONS = ['approved', 'rejected'] as const;
export type KycDecision = (typeof KYC_DECISIONS)[number];

export interface KycSubmission {
  id: string;
  /** Stellar public key of the investor who submitted. */
  userId: string;
  status: KycStatus;
  /** Stellar public key of the operator who reviewed the submission. */
  reviewedBy: string | null;
  reviewedAt: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}
