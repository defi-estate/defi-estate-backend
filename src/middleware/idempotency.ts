import { createHash } from 'node:crypto';
import { Elysia } from 'elysia';
import { and, eq, lt } from 'drizzle-orm';
import type { Database } from '../db';
import { idempotencyKeys } from '../db/schema';
import type { ApiError } from '../shared';

export interface IdempotencyRecord {
  key: string;
  route: string;
  requestHash: string;
  statusCode: number;
  response: unknown;
  expiresAt: Date;
}

export interface IdempotencyStore {
  get(key: string, route: string): Promise<IdempotencyRecord | null>;
  put(record: IdempotencyRecord): Promise<void>;
  deleteExpired(now: Date): Promise<void>;
}

export class DrizzleIdempotencyStore implements IdempotencyStore {
  constructor(private readonly db: Database) {}

  async get(key: string, route: string): Promise<IdempotencyRecord | null> {
    const [row] = await this.db
      .select()
      .from(idempotencyKeys)
      .where(and(eq(idempotencyKeys.key, key), eq(idempotencyKeys.route, route)));
    return row ?? null;
  }

  async put(record: IdempotencyRecord): Promise<void> {
    await this.db
      .insert(idempotencyKeys)
      .values(record)
      .onConflictDoUpdate({ target: [idempotencyKeys.key, idempotencyKeys.route], set: record });
  }

  async deleteExpired(now: Date): Promise<void> {
    await this.db.delete(idempotencyKeys).where(lt(idempotencyKeys.expiresAt, now));
  }
}

export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>();

  async get(key: string, route: string) {
    return this.records.get(`${route}\n${key}`) ?? null;
  }

  async put(record: IdempotencyRecord) {
    this.records.set(`${record.route}\n${record.key}`, record);
  }

  async deleteExpired(now: Date) {
    for (const [id, record] of this.records) {
      if (record.expiresAt <= now) this.records.delete(id);
    }
  }
}

export interface IdempotencyOptions {
  store?: IdempotencyStore;
  ttlMs?: number;
  now?: () => Date;
}

const HEADER = 'idempotency-key';
const KEY_PATTERN = /^[\w.:-]{1,255}$/;

function fail(code: string, message: string): ApiError {
  return { success: false, error: { code, message } };
}

function hashBody(body: unknown): string {
  const serialized = typeof body === 'string' ? body : JSON.stringify(body ?? null);
  return createHash('sha256').update(serialized).digest('hex');
}

/**
 * `Idempotency-Key` support for POST requests. A retry with the same key and
 * body replays the stored response; the same key with a different body is
 * rejected with 422. Only successful (2xx) responses are stored, so a failed
 * call can be retried. Without a store the plugin is a no-op.
 */
export function idempotency({
  store,
  ttlMs = 24 * 60 * 60 * 1000,
  now = () => new Date(),
}: IdempotencyOptions = {}) {
  const inFlight = new Set<string>();
  const pending = new WeakMap<Request, IdempotencyRecord>();

  return (
    new Elysia({ name: 'idempotency', seed: store })
      .onBeforeHandle({ as: 'global' }, async ({ request, body, set }) => {
        if (!store || request.method !== 'POST') return;
        const key = request.headers.get(HEADER);
        if (!key) return;
        if (!KEY_PATTERN.test(key)) {
          set.status = 400;
          return fail(
            'INVALID_IDEMPOTENCY_KEY',
            'Idempotency-Key must be 1-255 URL-safe characters',
          );
        }

        const route = new URL(request.url).pathname;
        const requestHash = hashBody(body);
        const existing = await store.get(key, route);
        if (existing && existing.expiresAt > now()) {
          if (existing.requestHash !== requestHash) {
            set.status = 422;
            return fail(
              'IDEMPOTENCY_KEY_REUSED',
              'This Idempotency-Key was used with a different body',
            );
          }
          set.status = existing.statusCode;
          set.headers['idempotent-replayed'] = 'true';
          return existing.response;
        }

        const lock = `${route}\n${key}`;
        if (inFlight.has(lock)) {
          set.status = 409;
          return fail(
            'IDEMPOTENCY_IN_PROGRESS',
            'A request with this Idempotency-Key is in progress',
          );
        }
        inFlight.add(lock);
        pending.set(request, {
          key,
          route,
          requestHash,
          statusCode: 0,
          response: null,
          expiresAt: new Date(now().getTime() + ttlMs),
        });
      })
      .onAfterHandle({ as: 'global' }, async ({ request, set, responseValue }) => {
        const record = pending.get(request);
        if (!record || !store) return;
        try {
          const status = typeof set.status === 'number' ? set.status : 200;
          if (status >= 200 && status < 300) {
            await store.put({ ...record, statusCode: status, response: responseValue });
          }
        } finally {
          release(request);
        }
      })
      // A thrown error skips onAfterHandle; free the key so the client can retry.
      // Register this plugin before the error handler, which ends the onError chain.
      .onError({ as: 'global' }, ({ request }) => {
        release(request);
      })
      .onAfterResponse({ as: 'global' }, ({ request }) => {
        release(request);
      })
  );

  function release(request: Request): void {
    const record = pending.get(request);
    if (!record) return;
    pending.delete(request);
    inFlight.delete(`${record.route}\n${record.key}`);
  }
}
