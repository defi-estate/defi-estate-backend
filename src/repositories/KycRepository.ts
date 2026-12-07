import { and, desc, eq } from 'drizzle-orm';
import type { Database } from '../db';
import { kycSubmissions, type KycSubmissionRow } from '../db/schema';
import type { KycDecision, KycStatus, KycSubmission } from '../shared';

export interface KycReviewRecord {
  status: KycDecision;
  reviewedBy: string;
  notes: string | null;
}

export interface KycRepository {
  create(userId: string): Promise<KycSubmission>;
  findById(id: string): Promise<KycSubmission | null>;
  /** Most recent submission for an investor, which decides whether they are verified. */
  latestForUser(userId: string): Promise<KycSubmission | null>;
  listByStatus(status: KycStatus): Promise<KycSubmission[]>;
  /** Records a decision on a pending submission. Returns null when it is not pending. */
  review(id: string, decision: KycReviewRecord): Promise<KycSubmission | null>;
}

function toSubmission(row: KycSubmissionRow): KycSubmission {
  return {
    ...row,
    reviewedAt: row.reviewedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class DrizzleKycRepository implements KycRepository {
  constructor(private readonly db: Database) {}

  async create(userId: string): Promise<KycSubmission> {
    const [row] = await this.db.insert(kycSubmissions).values({ userId }).returning();
    return toSubmission(row!);
  }

  async findById(id: string): Promise<KycSubmission | null> {
    const [row] = await this.db.select().from(kycSubmissions).where(eq(kycSubmissions.id, id));
    return row ? toSubmission(row) : null;
  }

  async latestForUser(userId: string): Promise<KycSubmission | null> {
    const [row] = await this.db
      .select()
      .from(kycSubmissions)
      .where(eq(kycSubmissions.userId, userId))
      .orderBy(desc(kycSubmissions.createdAt))
      .limit(1);
    return row ? toSubmission(row) : null;
  }

  async listByStatus(status: KycStatus): Promise<KycSubmission[]> {
    const rows = await this.db
      .select()
      .from(kycSubmissions)
      .where(eq(kycSubmissions.status, status))
      .orderBy(desc(kycSubmissions.createdAt));
    return rows.map(toSubmission);
  }

  async review(id: string, decision: KycReviewRecord): Promise<KycSubmission | null> {
    const now = new Date();
    // The status guard in the WHERE clause makes concurrent reviews race-safe.
    const [row] = await this.db
      .update(kycSubmissions)
      .set({ ...decision, reviewedAt: now, updatedAt: now })
      .where(and(eq(kycSubmissions.id, id), eq(kycSubmissions.status, 'pending')))
      .returning();
    return row ? toSubmission(row) : null;
  }
}

export class InMemoryKycRepository implements KycRepository {
  private readonly items: KycSubmission[] = [];

  async create(userId: string): Promise<KycSubmission> {
    const now = new Date().toISOString();
    const submission: KycSubmission = {
      id: crypto.randomUUID(),
      userId,
      status: 'pending',
      reviewedBy: null,
      reviewedAt: null,
      notes: null,
      createdAt: now,
      updatedAt: now,
    };
    this.items.push(submission);
    return submission;
  }

  async findById(id: string): Promise<KycSubmission | null> {
    return this.items.find((item) => item.id === id) ?? null;
  }

  async latestForUser(userId: string): Promise<KycSubmission | null> {
    return this.items.findLast((item) => item.userId === userId) ?? null;
  }

  async listByStatus(status: KycStatus): Promise<KycSubmission[]> {
    return this.items.filter((item) => item.status === status).reverse();
  }

  async review(id: string, decision: KycReviewRecord): Promise<KycSubmission | null> {
    const index = this.items.findIndex((item) => item.id === id && item.status === 'pending');
    if (index === -1) return null;
    const now = new Date().toISOString();
    const updated: KycSubmission = {
      ...this.items[index]!,
      ...decision,
      reviewedAt: now,
      updatedAt: now,
    };
    this.items[index] = updated;
    return updated;
  }
}
