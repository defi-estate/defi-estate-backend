import { Elysia } from 'elysia';
import { HttpError } from '../lib/errors';
import type { AuthService, AuthUser } from '../services/AuthService';
import type { UserRole } from '../repositories/UserRepository';

export type { AuthUser } from '../services/AuthService';
export type { UserRole } from '../repositories/UserRepository';

/**
 * Resolves the bearer token on every request into `user` (null when the
 * request is anonymous or the token is invalid). Route handlers then call
 * `requireUser` / `requireRole` to enforce access.
 */
// Unnamed on purpose: each route group gets its own derive, and a `seed` would be
// JSON-serialised by Elysia, which fails on services holding a database client.
export const authPlugin = (auth: AuthService) =>
  new Elysia().derive({ as: 'scoped' }, async ({ request }) => ({
    user: await auth.authenticate(request.headers.get('authorization')),
  }));

export function requireUser(user: AuthUser | null): AuthUser {
  if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required');
  return user;
}

export function requireRole(user: AuthUser | null, role: UserRole): AuthUser {
  const current = requireUser(user);
  if (current.role !== role) {
    throw new HttpError(403, 'FORBIDDEN', 'Insufficient permissions');
  }
  return current;
}

/** OpenAPI security requirement for routes that need a bearer token. */
export const bearerSecurity = [{ bearerAuth: [] as string[] }];
