import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../db';
import { holderBalances } from '../db/schema';
import type { HolderBalance } from '../shared';

export interface HolderBalanceRepository {
  /** Holders with a positive balance, largest first. */
  listByProperty(propertyId: string): Promise<HolderBalance[]>;
  /** Adds `delta` (may be negative) to a holder's balance, flooring at zero. */
  adjust(propertyId: string, holder: string, delta: bigint): Promise<void>;
}

export class DrizzleHolderBalanceRepository implements HolderBalanceRepository {
  constructor(private readonly db: Pick<Database, 'select' | 'insert'>) {}

  async listByProperty(propertyId: string): Promise<HolderBalance[]> {
    const rows = await this.db
      .select()
      .from(holderBalances)
      .where(
        and(eq(holderBalances.propertyId, propertyId), sql`${holderBalances.balance}::numeric > 0`),
      )
      .orderBy(desc(sql`${holderBalances.balance}::numeric`));
    return rows.map((row) => ({
      propertyId: row.propertyId,
      holder: row.holder,
      balance: row.balance,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async adjust(propertyId: string, holder: string, delta: bigint): Promise<void> {
    const initial = delta > 0n ? delta : 0n;
    // Single upsert: the arithmetic runs in SQL so concurrent adjustments cannot lose updates.
    await this.db
      .insert(holderBalances)
      .values({ propertyId, holder, balance: initial.toString() })
      .onConflictDoUpdate({
        target: [holderBalances.propertyId, holderBalances.holder],
        set: {
          balance: sql`greatest(${holderBalances.balance}::numeric + ${delta.toString()}::numeric, 0)::text`,
          updatedAt: new Date(),
        },
      });
  }
}

export class InMemoryHolderBalanceRepository implements HolderBalanceRepository {
  private readonly balances = new Map<string, HolderBalance>();

  async listByProperty(propertyId: string): Promise<HolderBalance[]> {
    return [...this.balances.values()]
      .filter((b) => b.propertyId === propertyId && BigInt(b.balance) > 0n)
      .sort((a, b) => (BigInt(b.balance) > BigInt(a.balance) ? 1 : -1));
  }

  async adjust(propertyId: string, holder: string, delta: bigint): Promise<void> {
    const key = `${propertyId}:${holder}`;
    const current = BigInt(this.balances.get(key)?.balance ?? '0');
    const next = current + delta;
    this.balances.set(key, {
      propertyId,
      holder,
      balance: (next > 0n ? next : 0n).toString(),
      updatedAt: new Date().toISOString(),
    });
  }
}
