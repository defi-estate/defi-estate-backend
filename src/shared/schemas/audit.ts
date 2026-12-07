import { z } from 'zod';
import { paginationSchema } from './property';

export const auditQuerySchema = paginationSchema.extend({
  entityType: z.string().trim().min(1).max(64).optional(),
  entityId: z.string().uuid().optional(),
});
export type AuditQueryInput = z.infer<typeof auditQuerySchema>;
