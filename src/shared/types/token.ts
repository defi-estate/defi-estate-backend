export const TRANSACTION_KINDS = ['whitelist', 'mint', 'distribute'] as const;
export type TransactionKind = (typeof TRANSACTION_KINDS)[number];

export const TRANSACTION_STATUSES = ['pending', 'submitted', 'confirmed', 'failed'] as const;
export type TransactionStatus = (typeof TRANSACTION_STATUSES)[number];

/** An admin-signed contract call recorded by the API. */
export interface ContractTransaction {
  id: string;
  propertyId: string;
  kind: TransactionKind;
  walletAddress: string | null;
  txHash: string | null;
  status: TransactionStatus;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HolderBalance {
  propertyId: string;
  holder: string;
  /** Token balance in the smallest unit, as a decimal string. */
  balance: string;
  updatedAt: string;
}

export const DISTRIBUTION_STATUSES = ['pending', 'submitted', 'completed', 'failed'] as const;
export type DistributionStatus = (typeof DISTRIBUTION_STATUSES)[number];

export interface Distribution {
  id: string;
  propertyId: string;
  period: string;
  grossAmount: string;
  snapshotLedger: number;
  /** Holder public key -> allocated amount (decimal string). */
  allocations: Record<string, string>;
  txHashes: string[];
  status: DistributionStatus;
  createdAt: string;
}
