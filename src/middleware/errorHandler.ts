import { Elysia } from 'elysia';
import { ZodError } from 'zod';
import type { ApiError } from '../shared';
import { HttpError } from '../lib/errors';

export { HttpError } from '../lib/errors';

const fail = (code: string, message: string, details?: unknown): ApiError => ({
  success: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

export const errorHandler = new Elysia({ name: 'error-handler' }).onError(
  { as: 'global' },
  ({ error, code, set }): ApiError => {
    if (error instanceof HttpError) {
      set.status = error.status;
      return fail(error.code, error.message, error.details);
    }
    if (error instanceof ZodError) {
      set.status = 400;
      return fail('VALIDATION_ERROR', 'Invalid request', error.issues);
    }
    if (code === 'VALIDATION') {
      set.status = 400;
      return fail('VALIDATION_ERROR', 'Invalid request', error.all);
    }
    if (code === 'PARSE') {
      set.status = 400;
      return fail('INVALID_BODY', 'Request body could not be parsed');
    }
    if (code === 'NOT_FOUND') {
      set.status = 404;
      return fail('NOT_FOUND', 'Route not found');
    }
    console.error(error);
    set.status = 500;
    return fail('INTERNAL_ERROR', 'Internal server error');
  },
);
