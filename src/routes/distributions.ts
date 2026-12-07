import { Elysia, t } from 'elysia';
import {
  apiErrorSchema,
  apiSuccessSchema,
  createDistributionSchema,
  type ApiSuccess,
  type Distribution,
} from '../shared';
import { HttpError } from '../lib/errors';
import { authPlugin, bearerSecurity, requireRole } from '../middleware/auth';
import type { AuthService } from '../services/AuthService';
import type { AuditService } from '../services/AuditService';
import type { DistributionService } from '../services/DistributionService';
import type { PropertyRepository } from '../repositories/PropertyRepository';

const distributionSchema = t.Object({
  id: t.String(),
  propertyId: t.String(),
  period: t.String(),
  grossAmount: t.String(),
  snapshotLedger: t.Number(),
  allocations: t.Record(t.String(), t.String()),
  txHashes: t.Array(t.String()),
  status: t.UnionEnum(['pending', 'submitted', 'completed', 'failed']),
  createdAt: t.String(),
});

const errors = {
  400: apiErrorSchema,
  401: apiErrorSchema,
  403: apiErrorSchema,
  404: apiErrorSchema,
};

export interface DistributionRouteDeps {
  auth: AuthService;
  properties: PropertyRepository;
  distributions: DistributionService;
  audit?: AuditService;
}

export function distributionRoutes({
  auth,
  properties,
  distributions,
  audit,
}: DistributionRouteDeps) {
  const loadTokenized = async (id: string) => {
    const property = await properties.get(id);
    if (!property) throw new HttpError(404, 'PROPERTY_NOT_FOUND', 'Property not found');
    if (property.status !== 'tokenized') {
      throw new HttpError(409, 'PROPERTY_NOT_TOKENIZED', 'Property is not tokenized');
    }
    return property;
  };

  return new Elysia({
    prefix: '/properties/:id/distributions',
    detail: { tags: ['Distributions'] },
  })
    .use(authPlugin(auth))
    .get(
      '/',
      async ({ params, user }): Promise<ApiSuccess<Distribution[]>> => {
        requireRole(user, 'operator');
        const property = await properties.get(params.id);
        if (!property) throw new HttpError(404, 'PROPERTY_NOT_FOUND', 'Property not found');
        return { success: true, data: await distributions.list(property.id) };
      },
      {
        params: t.Object({ id: t.String({ format: 'uuid' }) }),
        detail: {
          summary: 'List distributions of a property (operator)',
          security: bearerSecurity,
        },
        response: { 200: apiSuccessSchema(t.Array(distributionSchema)), ...errors },
      },
    )
    .post(
      '/',
      async ({ params, body, user, set }): Promise<ApiSuccess<Distribution>> => {
        const operator = requireRole(user, 'operator');
        const input = createDistributionSchema.parse(body);
        const property = await loadTokenized(params.id);
        const distribution = await distributions.create(property.id, input);
        await audit?.log({
          actor: operator.publicKey,
          action: 'distribution.create',
          entityType: 'distribution',
          entityId: distribution.id,
          after: distribution,
        });
        set.status = 201;
        return { success: true, data: distribution };
      },
      {
        params: t.Object({ id: t.String({ format: 'uuid' }) }),
        detail: {
          summary: 'Distribute a period of rental yield to holders (operator)',
          security: bearerSecurity,
        },
        response: {
          201: apiSuccessSchema(distributionSchema),
          409: apiErrorSchema,
          502: apiErrorSchema,
          ...errors,
        },
      },
    );
}
