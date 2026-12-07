import { t, type TSchema } from 'elysia';

export interface ApiSuccess<T> {
  success: true;
  data: T;
}

export interface ApiError {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

/**
 * Reusable Elysia schema for the error branch of the `ApiResponse<T>` envelope.
 */
export const apiErrorSchema = t.Object({
  success: t.Literal(false),
  error: t.Object({
    code: t.String(),
    message: t.String(),
    details: t.Optional(t.Unknown()),
  }),
});

/**
 * Build an Elysia schema for the success branch of the `ApiResponse<T>` envelope.
 */
export const apiSuccessSchema = <T extends TSchema>(dataSchema: T) =>
  t.Object({
    success: t.Literal(true),
    data: dataSchema,
  });

/**
 * Build an Elysia schema for the full `ApiResponse<T>` envelope (success or error).
 */
export const apiResponseSchema = <T extends TSchema>(dataSchema: T) =>
  t.Union([apiSuccessSchema(dataSchema), apiErrorSchema]);
