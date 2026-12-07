/**
 * An expected failure that maps directly onto an HTTP response.
 * The error handler renders it as the `ApiError` envelope.
 */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const notFound = (what: string, code = 'NOT_FOUND') =>
  new HttpError(404, code, `${what} not found`);
