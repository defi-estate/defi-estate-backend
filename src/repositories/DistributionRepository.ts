import { and, desc, eq } from 'drizzle-orm';
import type { Database } from '../db';
import { distributions, type DistributionRow } from '../db/schema';
import type { Distribution, DistributionStatus } from '../shared';

export interface NewDistribution {
  propertyId: string;
  period: string;
  grossAmount: string;
  snapshotLedger: number;
  allocations: Record<string, string>;
}

export interface DistributionRepository {
  findByPeriod(propertyId: string, period: string): Promise<Distribution | null>;
  listByProperty(propertyId: string): Promise<Distribution[]>;
  /** Inserts a pending distribution; returns null if one already exists for the period. */
  create(input: NewDistribution): Promise<Distribution | null>;
  update(
    id: string,
    patch: { status: DistributionStatus; txHashes: string[] },
  ): Promise<Distribution>;
}

function toDistribution(row: DistributionRow): Distribution {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

export class DrizzleDistributionRepository implements DistributionRepository {
  constructor(private readonly db: Database) {}

  async findByPeriod(propertyId: string, period: string): Promise<Distribution | null> {
    const [row] = await this.db
      .select()
      .from(distributions)
      .where(and(eq(distributions.propertyId, propertyId), eq(distributions.period, period)));
    return row ? toDistribution(row) : null;
  }

  async listByProperty(propertyId: string): Promise<Distribution[]> {
    const rows = await this.db
      .select()
      .from(distributions)
      .where(eq(distributions.propertyId, propertyId))
      .orderBy(desc(distributions.createdAt));
    return rows.map(toDistribution);
  }

  async create(input: NewDistribution): Promise<Distribution | null> {
    // The unique (property_id, period) index turns a concurrent duplicate into a no-op.
    const [row] = await this.db
      .insert(distributions)
      .values(input)
      .onConflictDoNothing()
      .returning();
    return row ? toDistribution(row) : null;
  }

  async update(id: string, patch: { status: DistributionStatus; txHashes: string[] }) {
    const [row] = await this.db
      .update(distributions)
      .set(patch)
      .where(eq(distributions.id, id))
      .returning();
    if (!row) throw new Error(`Distribution ${id} not found`);
    return toDistribution(row);
  }
}

export class InMemoryDistributionRepository implements DistributionRepository {
  private readonly items = new Map<string, Distribution>();

  async findByPeriod(propertyId: string, period: string): Promise<Distribution | null> {
    return (
      [...this.items.values()].find((d) => d.propertyId === propertyId && d.period === period) ??
      null
    );
  }

  async listByProperty(propertyId: string): Promise<Distribution[]> {
    return [...this.items.values()].filter((d) => d.propertyId === propertyId).reverse();
  }

  async create(input: NewDistribution): Promise<Distribution | null> {
    if (await this.findByPeriod(input.propertyId, input.period)) return null;
    const distribution: Distribution = {
      ...input,
      id: crypto.randomUUID(),
      txHashes: [],
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
    this.items.set(distribution.id, distribution);
    return distribution;
  }

  async update(id: string, patch: { status: DistributionStatus; txHashes: string[] }) {
    const current = this.items.get(id);
    if (!current) throw new Error(`Distribution ${id} not found`);
    const next = { ...current, ...patch };
    this.items.set(id, next);
    return next;
  }
}
