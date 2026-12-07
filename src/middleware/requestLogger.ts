import { Elysia } from 'elysia';

const REQUEST_ID_HEADER = 'x-request-id';
const REQUEST_ID_PATTERN = /^[\w.-]{1,128}$/;

export interface RequestLogEntry {
  level: 'info';
  msg: 'request';
  requestId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
}

/**
 * Gives every request an x-request-id (reusing a well-formed incoming one),
 * echoes it on the response, and writes one JSON line per request. Only
 * method, path, status and duration are logged: never bodies, headers,
 * query strings or secrets.
 */
export function requestLogger(write: (entry: RequestLogEntry) => void = defaultWrite) {
  return new Elysia({ name: 'request-logger' })
    .derive({ as: 'global' }, ({ request, set }) => {
      const incoming = request.headers.get(REQUEST_ID_HEADER)?.trim();
      const requestId =
        incoming && REQUEST_ID_PATTERN.test(incoming) ? incoming : crypto.randomUUID();
      set.headers[REQUEST_ID_HEADER] = requestId;
      return { requestId, requestStartedAt: performance.now() };
    })
    .onAfterResponse({ as: 'global' }, ({ request, set, requestId, requestStartedAt }) => {
      write({
        level: 'info',
        msg: 'request',
        requestId: requestId ?? 'unknown',
        method: request.method,
        path: new URL(request.url).pathname,
        status: typeof set.status === 'number' ? set.status : 200,
        durationMs: Math.round((performance.now() - (requestStartedAt ?? 0)) * 1000) / 1000,
      });
    });
}

function defaultWrite(entry: RequestLogEntry): void {
  console.info(JSON.stringify(entry));
}
