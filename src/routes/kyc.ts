import { Elysia, t } from 'elysia';
import {
  apiErrorSchema,
  apiSuccessSchema,
  kycListQuerySchema,
  kycReviewSchema,
  type ApiSuccess,
  type KycSubmission,
} from '../shared';
import { HttpError } from '../lib/errors';
import { authPlugin, bearerSecurity, requireRole } from '../middleware/auth';
import type { AuthService } from '../services/AuthService';
import type { AuditService } from '../services/AuditService';
import type { NotificationQueue } from '../services/NotificationService';
import type { KycRepository } from '../repositories/KycRepository';

const ok = <T>(data: T): ApiSuccess<T> => ({ success: true, data });

const submissionSchema = t.Object({
  id: t.String(),
  userId: t.String(),
  status: t.UnionEnum(['pending', 'approved', 'rejected']),
  reviewedBy: t.Union([t.String(), t.Null()]),
  reviewedAt: t.Union([t.String(), t.Null()]),
  notes: t.Union([t.String(), t.Null()]),
  createdAt: t.String(),
  updatedAt: t.String(),
});

const errors = { 400: apiErrorSchema, 401: apiErrorSchema, 403: apiErrorSchema };

export interface KycRouteDeps {
  auth: AuthService;
  kyc: KycRepository;
  audit?: AuditService;
  notifications?: NotificationQueue;
}

export function kycRoutes({ auth, kyc, audit, notifications }: KycRouteDeps) {
  return new Elysia({ prefix: '/kyc', detail: { tags: ['KYC'] } })
    .use(authPlugin(auth))
    .post(
      '/',
      async ({ user, set }): Promise<ApiSuccess<KycSubmission>> => {
        const investor = requireRole(user, 'investor');
        const latest = await kyc.latestForUser(investor.publicKey);
        if (latest?.status === 'pending' || latest?.status === 'approved') {
          throw new HttpError(
            409,
            'KYC_ALREADY_SUBMITTED',
            `A ${latest.status} KYC submission already exists`,
          );
        }
        set.status = 201;
        return ok(await kyc.create(investor.publicKey));
      },
      {
        detail: { summary: 'Submit KYC for review (investor)', security: bearerSecurity },
        response: { 201: apiSuccessSchema(submissionSchema), 409: apiErrorSchema, ...errors },
      },
    )
    .get(
      '/me',
      async ({ user }): Promise<ApiSuccess<KycSubmission | null>> => {
        const investor = requireRole(user, 'investor');
        return ok(await kyc.latestForUser(investor.publicKey));
      },
      {
        detail: { summary: 'Latest KYC submission of the caller', security: bearerSecurity },
        response: { 200: apiSuccessSchema(t.Union([submissionSchema, t.Null()])), ...errors },
      },
    )
    .get(
      '/',
      async ({ user, query }): Promise<ApiSuccess<KycSubmission[]>> => {
        requireRole(user, 'operator');
        const { status } = kycListQuerySchema.parse(query);
        return ok(await kyc.listByStatus(status));
      },
      {
        detail: { summary: 'List KYC submissions by status (operator)', security: bearerSecurity },
        response: { 200: apiSuccessSchema(t.Array(submissionSchema)), ...errors },
      },
    )
    .post(
      '/:id/review',
      async ({ user, params, body }): Promise<ApiSuccess<KycSubmission>> => {
        const operator = requireRole(user, 'operator');
        const input = kycReviewSchema.parse(body);
        const existing = await kyc.findById(params.id);
        if (!existing) throw new HttpError(404, 'KYC_NOT_FOUND', 'KYC submission not found');

        const updated = await kyc.review(params.id, { ...input, reviewedBy: operator.publicKey });
        if (!updated) {
          throw new HttpError(409, 'KYC_ALREADY_REVIEWED', 'KYC submission was already reviewed');
        }

        await audit?.log({
          actor: operator.publicKey,
          action: 'kyc.review',
          entityType: 'kyc_submission',
          entityId: updated.id,
          before: existing,
          after: updated,
        });
        await notifications?.enqueue({
          recipient: updated.userId,
          type: 'kyc_decision',
          payload: { submissionId: updated.id, decision: updated.status, notes: updated.notes },
        });
        return ok(updated);
      },
      {
        params: t.Object({ id: t.String({ format: 'uuid' }) }),
        detail: {
          summary: 'Approve or reject a KYC submission (operator)',
          security: bearerSecurity,
        },
        response: {
          200: apiSuccessSchema(submissionSchema),
          404: apiErrorSchema,
          409: apiErrorSchema,
          ...errors,
        },
      },
    );
}
