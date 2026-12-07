import { describe, expect, it } from 'bun:test';
import { Elysia } from 'elysia';
import { rateLimit } from '../src/middleware/rateLimit';
import { requestLogger, type RequestLogEntry } from '../src/middleware/requestLogger';
import { idempotency, InMemoryIdempotencyStore } from '../src/middleware/idempotency';
import { errorHandler } from '../src/middleware/errorHandler';
import { buildTestApp, propertyPayload } from './helpers';

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`http://localhost${path}`, { headers });

describe('error handler', () => {
  it('wraps unknown routes in the error envelope', async () => {
    const { call } = buildTestApp();
    const res = await call('GET', '/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'NOT_FOUND', message: 'Route not found' },
    });
  });

  it('hides internal error messages', async () => {
    const app = new Elysia().use(errorHandler).get('/boom', () => {
      throw new Error('secret connection string');
    });
    const res = await app.handle(get('/boom'));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });
});

describe('request logger', () => {
  it('echoes a well-formed request id and logs one line without the query string', async () => {
    const lines: RequestLogEntry[] = [];
    const app = new Elysia().use(requestLogger((e) => lines.push(e))).get('/x', () => 'ok');
    const res = await app.handle(get('/x?token=abc', { 'x-request-id': 'req-123' }));
    expect(res.headers.get('x-request-id')).toBe('req-123');
    await Bun.sleep(5);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      requestId: 'req-123',
      method: 'GET',
      path: '/x',
      status: 200,
    });
  });

  it('replaces a malformed request id', async () => {
    const app = new Elysia().use(requestLogger(() => {})).get('/x', () => 'ok');
    const res = await app.handle(get('/x', { 'x-request-id': 'bad id with spaces' }));
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('rate limit', () => {
  it('returns 429 with Retry-After once the limit is exceeded', async () => {
    const app = new Elysia()
      .use(rateLimit({ limitPerMinute: 2, trustProxy: true }))
      .get('/x', () => 'ok');
    const headers = { 'x-forwarded-for': '203.0.113.7' };
    expect((await app.handle(get('/x', headers))).status).toBe(200);
    const second = await app.handle(get('/x', headers));
    expect(second.headers.get('x-ratelimit-remaining')).toBe('0');
    const third = await app.handle(get('/x', headers));
    expect(third.status).toBe(429);
    expect(third.headers.get('retry-after')).not.toBeNull();
    expect(((await third.json()) as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
  });

  it('counts clients separately and resets after the window', async () => {
    let now = 0;
    const app = new Elysia()
      .use(rateLimit({ limitPerMinute: 1, trustProxy: true, now: () => now }))
      .get('/x', () => 'ok');
    const a = { 'x-forwarded-for': '198.51.100.1' };
    const b = { 'x-forwarded-for': '198.51.100.2' };
    expect((await app.handle(get('/x', a))).status).toBe(200);
    expect((await app.handle(get('/x', b))).status).toBe(200);
    expect((await app.handle(get('/x', a))).status).toBe(429);
    now += 60_000;
    expect((await app.handle(get('/x', a))).status).toBe(200);
  });

  it('ignores X-Forwarded-For unless trustProxy is set', async () => {
    const app = new Elysia().use(rateLimit({ limitPerMinute: 1 })).get('/x', () => 'ok');
    await app.handle(get('/x', { 'x-forwarded-for': '1.1.1.1' }));
    const spoofed = await app.handle(get('/x', { 'x-forwarded-for': '2.2.2.2' }));
    expect(spoofed.status).toBe(429);
  });

  it('never limits health checks', async () => {
    const app = new Elysia().use(rateLimit({ limitPerMinute: 1 })).get('/health', () => 'ok');
    for (let i = 0; i < 3; i += 1) {
      expect((await app.handle(get('/health'))).status).toBe(200);
    }
  });
});

describe('idempotency', () => {
  it('replays a retried POST instead of creating a second property', async () => {
    const ctx = buildTestApp();
    const { token } = await ctx.signIn('operator');
    const headers = { 'idempotency-key': 'create-lekki-1' };
    const first = await ctx.call('POST', '/properties', propertyPayload, token, headers);
    const retry = await ctx.call('POST', '/properties', propertyPayload, token, headers);
    expect(retry.status).toBe(201);
    expect(retry.body.data.id).toBe(first.body.data.id);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect((await ctx.call('GET', '/properties')).body.data.total).toBe(1);
  });

  it('rejects the same key with a different body', async () => {
    const ctx = buildTestApp();
    const { token } = await ctx.signIn('operator');
    const headers = { 'idempotency-key': 'k1' };
    await ctx.call('POST', '/properties', propertyPayload, token, headers);
    const res = await ctx.call(
      'POST',
      '/properties',
      { ...propertyPayload, name: 'Something else' },
      token,
      headers,
    );
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('does not store failed responses, so the request can be retried', async () => {
    const ctx = buildTestApp();
    const { token } = await ctx.signIn('operator');
    const headers = { 'idempotency-key': 'k2' };
    const bad = { ...propertyPayload, totalShares: 0 };
    expect((await ctx.call('POST', '/properties', bad, token, headers)).status).toBe(400);
    expect((await ctx.call('POST', '/properties', bad, token, headers)).status).toBe(400);
  });

  it('expires stored keys', async () => {
    let now = new Date('2026-01-01T00:00:00Z');
    const store = new InMemoryIdempotencyStore();
    let counter = 0;
    const app = new Elysia()
      .use(idempotency({ store, ttlMs: 1000, now: () => now }))
      .post('/x', () => ({ n: ++counter }));
    const req = () =>
      new Request('http://localhost/x', {
        method: 'POST',
        headers: { 'idempotency-key': 'k', 'content-type': 'application/json' },
        body: '{}',
      });
    expect(await (await app.handle(req())).json()).toEqual({ n: 1 });
    expect(await (await app.handle(req())).json()).toEqual({ n: 1 });
    now = new Date(now.getTime() + 2000);
    expect(await (await app.handle(req())).json()).toEqual({ n: 2 });
  });
});
