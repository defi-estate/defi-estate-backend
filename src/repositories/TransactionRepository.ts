import { eq } from 'drizzle-orm';
import type { Database } from '../db';
import { transactions, type TransactionRow } from '../db/schema';
import type { ContractTransaction, TransactionKind, TransactionStatus } from '../shared';

export interface RecordTransactionInput {
  propertyId: string;
  kind: TransactionKind;
  walletAddress: string | null;
}

export interface TransactionOutcome {
  status: TransactionStatus;
  txHash?: string | null;
  error?: string | null;
}

/**
 * Admin-signed contract calls are recorded as `pending` before submission and
 * then completed, so a crash mid-call still leaves a row to reconcile.
 */
export interface TransactionRepository {
  create(input: RecordTransactionInput): Promise<ContractTransaction>;
  complete(id: string, outcome: TransactionOutcome): Promise<ContractTransaction>;
}

function toTransaction(row: TransactionRow): ContractTransaction {
  return {
    id: row.id,
    propertyId: row.propertyId,
    kind: row.kind,
    walletAddress: row.walletAddress,
    txHash: row.txHash,
    status: row.status,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class DrizzleTransactionRepository implements TransactionRepository {
  constructor(private readonly db: Database) {}

  async create(input: RecordTransactionInput): Promise<ContractTransaction> {
    const [row] = await this.db.insert(transactions).values(input).returning();
    return toTransaction(row!);
  }

  async complete(id: string, outcome: TransactionOutcome): Promise<ContractTransaction> {
    const [row] = await this.db
      .update(transactions)
      .set({ ...outcome, updatedAt: new Date() })
      .where(eq(transactions.id, id))
      .returning();
    if (!row) throw new Error(`Transaction ${id} not found`);
    return toTransaction(row);
  }
}

export class InMemoryTransactionRepository implements TransactionRepository {
  readonly items = new Map<string, ContractTransaction>();

  async create(input: RecordTransactionInput): Promise<ContractTransaction> {
    const now = new Date().toISOString();
    const tx: ContractTransaction = {
      ...input,
      id: crypto.randomUUID(),
      txHash: null,
      status: 'pending',
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(tx.id, tx);
    return tx;
  }

  async complete(id: string, outcome: TransactionOutcome): Promise<ContractTransaction> {
    const current = this.items.get(id);
    if (!current) throw new Error(`Transaction ${id} not found`);
    const next = { ...current, ...outcome, updatedAt: new Date().toISOString() };
    this.items.set(id, next);
    return next;
  }
}
