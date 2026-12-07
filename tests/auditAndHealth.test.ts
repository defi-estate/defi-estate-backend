import { describe, expect, it } from 'bun:test';
import { Elysia } from 'elysia';
import { healthRoutes } from '../src/routes/health';
import { buildTestApp, propertyPayload } from './helpers';

describe('GET /audit', () => {
  it('lists entries newest first, filtered by entity, for operators only', async () => {
    const { call, signIn } = buildTestApp();
    const operator = await signIn('operator');
    const a = (await call('POST', '/properties', propertyPayload, operator.token)).body.data.id;
    await call('POST', '/properties', { ...propertyPayload, name: 'Second one' }, operator.token);
    await call('PATCH', `/properties/${a}`, { status: 'pending_review' }, operator.token);

    const all = await call('GET', '/audit', undefined, operator.token);
    expect(all.body.data.total).toBe(3);
    expect(all.body.data.items[0].action).toBe('property.update');

    const filtered = await call('GET', `/audit?entityId=${a}`, undefined, operator.token);
    expect(filtered.body.data.items.map((e: { action: string }) => e.action)).toEqual([
      'property.update',
      'property.create',
    ]);
    expect(filtered.body.data.items[0].before.status).toBe('draft');

    const investor = await signIn('investor');
    expect((await call('GET', '/audit', undefined, investor.token)).status).toBe(403);
  });
});

describe('health', () => {
  const ready = (pingDatabase?: () => Promise<void>) =>
    new Elysia()
      .use(healthRoutes({ pingDatabase, timeoutMs: 50 }))
      .handle(new Request('http://localhost/ready'));

  it('reports liveness', async () => {
    const { call } = buildTestApp();
    const res = await call('GET', '/health');
    expect(res.body.data.status).toBe('ok');
  });

  it('skips the database check when there is none', async () => {
    const res = await ready();
    expect(((await res.json()) as { data: { database: string } }).data.database).toBe('skipped');
  });

  it('returns 503 without leaking the driver error', async () => {
    const res = await ready(async () => {
      throw new Error('password authentication failed for user "admin"');
    });
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain('admin');
  });

  it('times out a hung database', async () => {
    const res = await ready(() => new Promise(() => {}));
    expect(res.status).toBe(503);
  });
});
