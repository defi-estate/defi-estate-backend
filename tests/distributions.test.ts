import { describe, expect, it } from 'bun:test';
import { allocateProRata, batchAllocations } from '../src/services/DistributionService';
import { buildTestApp, DISTRIBUTOR_CONTRACT } from './helpers';

describe('allocateProRata', () => {
  it('splits proportionally and sums exactly to the gross amount', () => {
    const allocations = allocateProRata(
      [
        { holder: 'A', balance: 1n },
        { holder: 'B', balance: 1n },
        { holder: 'C', balance: 1n },
      ],
      100n,
    );
    expect(allocations.reduce((sum, a) => sum + a.amount, 0n)).toBe(100n);
    // 33 each, remainder 1 to the first of the tied largest holders.
    expect(allocations.map((a) => a.amount)).toEqual([34n, 33n, 33n]);
  });

  it('gives the rounding remainder to the largest holder', () => {
    const allocations = allocateProRata(
      [
        { holder: 'small', balance: 1n },
        { holder: 'big', balance: 2n },
      ],
      10n,
    );
    expect(allocations).toEqual([
      { holder: 'small', amount: 3n },
      { holder: 'big', amount: 7n },
    ]);
  });

  it('ignores zero balances and returns nothing without holders', () => {
    expect(allocateProRata([{ holder: 'A', balance: 0n }], 100n)).toEqual([]);
    expect(allocateProRata([], 100n)).toEqual([]);
  });

  it('handles amounts beyond Number precision', () => {
    const gross = 10n ** 30n + 7n;
    const allocations = allocateProRata(
      [
        { holder: 'A', balance: 3n },
        { holder: 'B', balance: 7n },
      ],
      gross,
    );
    expect(allocations.reduce((sum, a) => sum + a.amount, 0n)).toBe(gross);
  });
});

describe('batchAllocations', () => {
  it('splits into batches of the given size', () => {
    expect(batchAllocations([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe('POST /properties/:id/distributions', () => {
  async function setup() {
    const ctx = buildTestApp();
    const operator = await ctx.signIn('operator');
    const propertyId = await ctx.tokenizedProperty(operator.token);
    return { ...ctx, operator, propertyId };
  }

  const body = { period: '2026-11', grossAmount: '1000', snapshotLedger: 123456 };

  it('distributes pro rata, records the tx and notifies each holder', async () => {
    const ctx = await setup();
    await ctx.holders.adjust(ctx.propertyId, 'GHOLDER1', 300n);
    await ctx.holders.adjust(ctx.propertyId, 'GHOLDER2', 700n);

    const res = await ctx.call(
      'POST',
      `/properties/${ctx.propertyId}/distributions`,
      body,
      ctx.operator.token,
    );
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      period: '2026-11',
      status: 'completed',
      allocations: { GHOLDER1: '300', GHOLDER2: '700' },
      txHashes: ['distribute-1'],
    });
    expect(ctx.contracts.calls[0]?.args[0]).toBe(DISTRIBUTOR_CONTRACT);
    expect(ctx.notifications.items.map((n) => n.recipient).sort()).toEqual([
      'GHOLDER1',
      'GHOLDER2',
    ]);

    const listed = await ctx.call(
      'GET',
      `/properties/${ctx.propertyId}/distributions`,
      undefined,
      ctx.operator.token,
    );
    expect(listed.body.data).toHaveLength(1);
  });

  it('refuses a second distribution for the same period', async () => {
    const ctx = await setup();
    await ctx.holders.adjust(ctx.propertyId, 'GHOLDER1', 1n);
    const path = `/properties/${ctx.propertyId}/distributions`;
    expect((await ctx.call('POST', path, body, ctx.operator.token)).status).toBe(201);
    const again = await ctx.call('POST', path, body, ctx.operator.token);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('DISTRIBUTION_EXISTS');
    expect(ctx.contracts.calls).toHaveLength(1);
  });

  it('returns 409 when nobody holds the token', async () => {
    const ctx = await setup();
    const res = await ctx.call(
      'POST',
      `/properties/${ctx.propertyId}/distributions`,
      body,
      ctx.operator.token,
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_HOLDERS');
  });

  it('marks the distribution failed when a batch cannot be submitted', async () => {
    const ctx = await setup();
    await ctx.holders.adjust(ctx.propertyId, 'GHOLDER1', 1n);
    ctx.contracts.failWith = new Error('rpc down');
    const path = `/properties/${ctx.propertyId}/distributions`;
    expect((await ctx.call('POST', path, body, ctx.operator.token)).status).toBe(500);
    const listed = await ctx.call('GET', path, undefined, ctx.operator.token);
    expect(listed.body.data[0]).toMatchObject({ status: 'failed', txHashes: [] });
  });

  it('validates the period format and forbids investors', async () => {
    const ctx = await setup();
    const path = `/properties/${ctx.propertyId}/distributions`;
    const bad = await ctx.call('POST', path, { ...body, period: 'November' }, ctx.operator.token);
    expect(bad.status).toBe(400);
    const investor = await ctx.signIn('investor');
    expect((await ctx.call('POST', path, body, investor.token)).status).toBe(403);
  });
});
