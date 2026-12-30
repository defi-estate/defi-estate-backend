import { Elysia, t } from 'elysia';
import {
  apiErrorSchema,
  apiSuccessSchema,
  authChallengeSchema,
  authVerifySchema,
  type ApiSuccess,
  type AuthChallenge,
  type AuthToken,
} from '../shared';
import { authPlugin, bearerSecurity, requireUser, type AuthUser } from '../middleware/auth';
import type { AuthService } from '../services/AuthService';

const ok = <T>(data: T): ApiSuccess<T> => ({ success: true, data });

const challengeResponse = apiSuccessSchema(t.Object({ nonce: t.String(), expiresAt: t.String() }));
const tokenResponse = apiSuccessSchema(
  t.Object({
    token: t.String(),
    publicKey: t.String(),
    role: t.UnionEnum(['investor', 'operator']),
    expiresAt: t.String(),
  }),
);
const meResponse = apiSuccessSchema(
  t.Object({ publicKey: t.String(), role: t.UnionEnum(['investor', 'operator']) }),
);

export function authRoutes(auth: AuthService) {
  return new Elysia({ prefix: '/auth', detail: { tags: ['Auth'] } })
    .use(authPlugin(auth))
    .post(
      '/challenge',
      ({ body }): ApiSuccess<AuthChallenge> =>
        ok(auth.createChallenge(authChallengeSchema.parse(body).publicKey)),
      {
        detail: {
          summary: 'Request a sign-in nonce',
          description:
            'Returns a single-use nonce for the given Stellar public key. Sign it with a wallet (SEP-53 signMessage) or sign its UTF-8 bytes with the matching secret key, then send the base64 signature to /auth/verify.',
        },
        response: { 200: challengeResponse, 400: apiErrorSchema, 503: apiErrorSchema },
      },
    )
    .post(
      '/verify',
      async ({ body }): Promise<ApiSuccess<AuthToken>> =>
        ok(await auth.verify(authVerifySchema.parse(body))),
      {
        detail: { summary: 'Exchange a signed nonce for a bearer token' },
        response: { 200: tokenResponse, 400: apiErrorSchema, 401: apiErrorSchema },
      },
    )
    .get('/me', ({ user }): ApiSuccess<AuthUser> => ok(requireUser(user)), {
      detail: { summary: 'Current user', security: bearerSecurity },
      response: { 200: meResponse, 401: apiErrorSchema },
    });
}
