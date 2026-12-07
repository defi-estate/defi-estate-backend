import { Elysia, t } from 'elysia';
import { apiErrorSchema, apiSuccessSchema } from '../shared';

export interface HealthRouteDeps {
  /** Checks the database; omit when running on in-memory repositories. */
  pingDatabase?: () => Promise<void>;
  /** Upper bound on the readiness probe, so a hung pool cannot hang the probe. */
  timeoutMs?: number;
}

const healthResponse = apiSuccessSchema(
  t.Object({ status: t.Literal('ok'), timestamp: t.String() }),
);

const readyResponse = apiSuccessSchema(
  t.Object({
    status: t.Literal('ready'),
    database: t.UnionEnum(['ok', 'skipped']),
    timestamp: t.String(),
  }),
);

function withTimeout(promise: Promise<void>, ms: number): Promise<void> {
  return Promise.race([
    promise,
    new Promise<void>((_, reject) =>
      setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms).unref?.(),
    ),
  ]);
}

export function healthRoutes({ pingDatabase, timeoutMs = 2000 }: HealthRouteDeps = {}) {
  return new Elysia({ detail: { tags: ['Health'] } })
    .get(
      '/health',
      () => ({
        success: true as const,
        data: { status: 'ok' as const, timestamp: new Date().toISOString() },
      }),
      { detail: { summary: 'Liveness check' }, response: { 200: healthResponse } },
    )
    .get(
      '/ready',
      async ({ set }) => {
        const timestamp = new Date().toISOString();
        if (!pingDatabase) {
          return {
            success: true as const,
            data: { status: 'ready' as const, database: 'skipped' as const, timestamp },
          };
        }
        try {
          await withTimeout(pingDatabase(), timeoutMs);
          return {
            success: true as const,
            data: { status: 'ready' as const, database: 'ok' as const, timestamp },
          };
        } catch (error) {
          console.error('Readiness check failed', error);
          set.status = 503;
          // Do not leak driver error text (hosts, users) to unauthenticated callers.
          return {
            success: false as const,
            error: { code: 'DATABASE_UNAVAILABLE', message: 'Database is unreachable' },
          };
        }
      },
      {
        detail: { summary: 'Readiness check' },
        response: { 200: readyResponse, 503: apiErrorSchema },
      },
    );
}
