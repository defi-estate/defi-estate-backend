import { Elysia, t } from 'elysia';
import {
  apiErrorSchema,
  apiSuccessSchema,
  auditQuerySchema,
  type ApiSuccess,
  type AuditEntry,
  type Paginated,
} from '../shared';
import { authPlugin, bearerSecurity, requireRole } from '../middleware/auth';
import type { AuthService } from '../services/AuthService';
import type { AuditService } from '../services/AuditService';

const auditEntrySchema = t.Object({
  id: t.String(),
  actor: t.String(),
  action: t.String(),
  entityType: t.String(),
  entityId: t.String(),
  before: t.Unknown(),
  after: t.Unknown(),
  createdAt: t.String(),
});

const listResponse = apiSuccessSchema(
  t.Object({
    items: t.Array(auditEntrySchema),
    page: t.Number(),
    pageSize: t.Number(),
    total: t.Number(),
    totalPages: t.Number(),
  }),
);

export interface AuditRouteDeps {
  auth: AuthService;
  audit: AuditService;
}

/** Read-only: audit rows are immutable through the API. */
export function auditRoutes({ auth, audit }: AuditRouteDeps) {
  return new Elysia({ prefix: '/audit', detail: { tags: ['Audit'] } })
    .use(authPlugin(auth))
    .get(
      '/',
      async ({ query, user }): Promise<ApiSuccess<Paginated<AuditEntry>>> => {
        requireRole(user, 'operator');
        return { success: true, data: await audit.list(auditQuerySchema.parse(query)) };
      },
      {
        detail: { summary: 'List audit entries (operator only)', security: bearerSecurity },
        response: {
          200: listResponse,
          400: apiErrorSchema,
          401: apiErrorSchema,
          403: apiErrorSchema,
        },
      },
    );
}
