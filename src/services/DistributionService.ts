import { HttpError } from '../lib/errors';
import type { CreateDistributionInput, Distribution } from '../shared';
import type { DistributionRepository } from '../repositories/DistributionRepository';
import type { HolderBalanceRepository } from '../repositories/HolderBalanceRepository';
import type { ContractGateway } from './StellarService';
import type { NotificationQueue } from './NotificationService';

/** Holders per `distribute` call, keeping each transaction within Soroban resource limits. */
export const MAX_BATCH_SIZE = 100;

export interface Allocation {
  holder: string;
  amount: bigint;
}

/**
 * Splits `grossAmount` across holders in proportion to their balances.
 * Each share is rounded down and the remainder goes to the largest holder
 * (first one on ties), so the allocations always sum to exactly `grossAmount`.
 */
export function allocateProRata(
  balances: { holder: string; balance: bigint }[],
  grossAmount: bigint,
): Allocation[] {
  if (grossAmount < 0n) throw new Error('grossAmount must be non-negative');
  const eligible = balances.filter((b) => b.balance > 0n);
  const total = eligible.reduce((sum, b) => sum + b.balance, 0n);
  if (total === 0n) return [];

  const allocations = eligible.map((b) => ({
    holder: b.holder,
    amount: (grossAmount * b.balance) / total,
  }));
  const remainder = grossAmount - allocations.reduce((sum, a) => sum + a.amount, 0n);

  let largest = 0;
  eligible.forEach((b, i) => {
    if (b.balance > eligible[largest]!.balance) largest = i;
  });
  allocations[largest]!.amount += remainder;
  return allocations;
}

export function batchAllocations<T>(items: T[], batchSize = MAX_BATCH_SIZE): T[][] {
  if (batchSize <= 0) throw new Error('batchSize must be positive');
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    batches.push(items.slice(i, i + batchSize));
  }
  return batches;
}

export interface DistributionServiceDeps {
  distributions: DistributionRepository;
  balances: HolderBalanceRepository;
  contracts: ContractGateway;
  /** Yield distributor contract, from src/shared/contracts/contracts.<network>.json. */
  distributorContractId: string;
  notifications?: NotificationQueue;
}

export class DistributionService {
  constructor(private readonly deps: DistributionServiceDeps) {}

  list(propertyId: string): Promise<Distribution[]> {
    return this.deps.distributions.listByProperty(propertyId);
  }

  /**
   * Allocates and submits a period's rental yield. Allocations use the
   * indexer's current balances; `snapshotLedger` is recorded for reference.
   * If a batch fails the distribution is marked failed with the hashes of
   * batches already sent, for manual reconciliation.
   */
  async create(propertyId: string, input: CreateDistributionInput): Promise<Distribution> {
    const { distributions, balances, contracts, distributorContractId, notifications } = this.deps;
    const grossAmount = BigInt(input.grossAmount);

    const holders = await balances.listByProperty(propertyId);
    const allocations = allocateProRata(
      holders.map((h) => ({ holder: h.holder, balance: BigInt(h.balance) })),
      grossAmount,
    );
    if (allocations.length === 0) {
      throw new HttpError(409, 'NO_HOLDERS', 'Property has no holders with a positive balance');
    }

    const record = await distributions.create({
      propertyId,
      period: input.period,
      grossAmount: input.grossAmount,
      snapshotLedger: input.snapshotLedger,
      allocations: Object.fromEntries(allocations.map((a) => [a.holder, a.amount.toString()])),
    });
    if (!record) {
      throw new HttpError(
        409,
        'DISTRIBUTION_EXISTS',
        `A distribution for ${input.period} already exists`,
      );
    }

    const txHashes: string[] = [];
    try {
      for (const batch of batchAllocations(allocations)) {
        const { txHash } = await contracts.distribute(
          distributorContractId,
          new Map(batch.map((a) => [a.holder, a.amount])),
        );
        txHashes.push(txHash);
      }
    } catch (error) {
      await distributions.update(record.id, { status: 'failed', txHashes });
      throw error;
    }

    const completed = await distributions.update(record.id, { status: 'completed', txHashes });
    for (const allocation of allocations) {
      await notifications?.enqueue({
        recipient: allocation.holder,
        type: 'yield_available',
        payload: {
          distributionId: completed.id,
          propertyId,
          period: input.period,
          amount: allocation.amount.toString(),
        },
      });
    }
    return completed;
  }
}
