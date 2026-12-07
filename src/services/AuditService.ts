import { and, count, desc, eq, type SQL } from 'drizzle-orm';
import type { Database } from '../db';
import { auditLog } from '../db/schema';
import { toPage, type AuditEntry, type AuditQueryInput, type Paginated } from '../shared';

export interface AuditLogInput {
  actor: string;
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
}

export interface AuditService {
  log(input: AuditLogInput): Promise<void>;
  list(query: AuditQueryInput): Promise<Paginated<AuditEntry>>;
}

/** Round-trip through JSON so stored snapshots never hold Dates, bigints or class instances. */
function snapshot(value: unknown): unknown {
  if (value === undefined) return null;
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

export class DrizzleAuditService implements AuditService {
  constructor(private readonly db: Database) {}

  async log(input: AuditLogInput): Promise<void> {
    await this.db.insert(auditLog).values({
      actor: input.actor,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      before: snapshot(input.before),
      after: snapshot(input.after),
    });
  }

  async list(query: AuditQueryInput): Promise<Paginated<AuditEntry>> {
    const { page, pageSize } = query;
    const conditions: SQL[] = [];
    if (query.entityType) conditions.push(eq(auditLog.entityType, query.entityType));
    if (query.entityId) conditions.push(eq(auditLog.entityId, query.entityId));
    const where = conditions.length ? and(...conditions) : undefined;

    const [rows, totals] = await Promise.all([
      this.db
        .select()
        .from(auditLog)
        .where(where)
        .orderBy(desc(auditLog.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize),
      this.db.select({ total: count() }).from(auditLog).where(where),
    ]);

    const items = rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
    return toPage(items, page, pageSize, totals[0]?.total ?? 0);
  }
}

export class InMemoryAuditService implements AuditService {
  private entries: AuditEntry[] = [];

  async log(input: AuditLogInput): Promise<void> {
    this.entries.push({
      id: crypto.randomUUID(),
      actor: input.actor,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      before: snapshot(input.before),
      after: snapshot(input.after),
      createdAt: new Date().toISOString(),
    });
  }

  async list(query: AuditQueryInput): Promise<Paginated<AuditEntry>> {
    const { page, pageSize } = query;
    const filtered = this.entries
      .filter((entry) => !query.entityType || entry.entityType === query.entityType)
      .filter((entry) => !query.entityId || entry.entityId === query.entityId)
      .reverse();
    const start = (page - 1) * pageSize;
    return toPage(filtered.slice(start, start + pageSize), page, pageSize, filtered.length);
  }
}
