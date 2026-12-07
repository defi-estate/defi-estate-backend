import { describe, expect, it } from 'bun:test';
import { HttpError } from '../src/lib/errors';
import { buildTestApp, propertyPayload, TOKEN_CONTRACT } from './helpers';

async function setup() {
  const ctx = buildTestApp();
  const operator = await ctx.signIn('operator');
  const investor = await ctx.signIn('investor');
  const propertyId = await ctx.tokenizedProperty(operator.token);
  const wallet = investor.keypair.publicKey();
  return { ...ctx, operator, investor, propertyId, wallet };
}

async function approveKyc(ctx: Awaited<ReturnType<typeof setup>>) {
  const submission = await ctx.kyc.create(ctx.wallet);
  await ctx.kyc.review(submission.id, {
    status: 'approved',
    reviewedBy: ctx.operator.keypair.publicKey(),
    notes: null,
  });
}

describe('whitelist and mint', () => {
  it('refuses wallets without approved KYC', async () => {
    const ctx = await setup();
    const res = await ctx.call(
      'POST',
      `/properties/${ctx.propertyId}/whitelist`,
      { walletAddress: ctx.wallet },
      ctx.operator.token,
    );
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('KYC_NOT_APPROVED');
    expect(ctx.contracts.calls).toHaveLength(0);
  });

  it('refuses properties that are not tokenized', async () => {
    const ctx = await setup();
    await approveKyc(ctx);
    const draft = await ctx.call('POST', '/properties', propertyPayload, ctx.operator.token);
    const res = await ctx.call(
      'POST',
      `/properties/${draft.body.data.id}/whitelist`,
      { walletAddress: ctx.wallet },
      ctx.operator.token,
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PROPERTY_NOT_TOKENIZED');
  });

  it('whitelists then mints, recording confirmed transactions', async () => {
    const ctx = await setup();
    await approveKyc(ctx);

    const whitelisted = await ctx.call(
      'POST',
      `/properties/${ctx.propertyId}/whitelist`,
      { walletAddress: ctx.wallet },
      ctx.operator.token,
    );
    expect(whitelisted.status).toBe(201);
    expect(whitelisted.body.data).toMatchObject({
      kind: 'whitelist',
      status: 'confirmed',
      txHash: 'setWhitelisted-1',
      walletAddress: ctx.wallet,
    });

    const minted = await ctx.call(
      'POST',
      `/properties/${ctx.propertyId}/mint`,
      { walletAddress: ctx.wallet, amount: '250' },
      ctx.operator.token,
    );
    expect(minted.status).toBe(201);
    expect(ctx.contracts.calls).toEqual([
      { method: 'setWhitelisted', args: [TOKEN_CONTRACT, ctx.wallet, true] },
      { method: 'mint', args: [TOKEN_CONTRACT, ctx.wallet, 250n] },
    ]);
  });

  it('records a failed transaction when the contract call fails', async () => {
    const ctx = await setup();
    await approveKyc(ctx);
    ctx.contracts.failWith = new HttpError(502, 'SOROBAN_SUBMISSION_FAILED', 'boom', {
      txHash: 'abc',
    });
    const res = await ctx.call(
      'POST',
      `/properties/${ctx.propertyId}/mint`,
      { walletAddress: ctx.wallet, amount: '1' },
      ctx.operator.token,
    );
    expect(res.status).toBe(502);
    const [stored] = [...ctx.transactions.items.values()];
    expect(stored).toMatchObject({ status: 'failed', txHash: 'abc', error: 'boom' });
  });

  it('rejects zero, negative and fractional amounts', async () => {
    const ctx = await setup();
    await approveKyc(ctx);
    for (const amount of ['0', '-5', '1.5', 'ten']) {
      const res = await ctx.call(
        'POST',
        `/properties/${ctx.propertyId}/mint`,
        { walletAddress: ctx.wallet, amount },
        ctx.operator.token,
      );
      expect(res.status).toBe(400);
    }
  });

  it('returns 503 when contract calls are not configured', async () => {
    const ctx = buildTestApp({ contracts: undefined });
    const operator = await ctx.signIn('operator');
    const investor = await ctx.signIn('investor');
    const propertyId = await ctx.tokenizedProperty(operator.token);
    const submission = await ctx.kyc.create(investor.keypair.publicKey());
    await ctx.kyc.review(submission.id, { status: 'approved', reviewedBy: 'x', notes: null });
    const res = await ctx.call(
      'POST',
      `/properties/${propertyId}/whitelist`,
      { walletAddress: investor.keypair.publicKey() },
      operator.token,
    );
    expect(res.status).toBe(503);
  });
});

describe('GET /properties/:id/holders', () => {
  it('lists positive balances, largest first, for operators only', async () => {
    const ctx = await setup();
    await ctx.holders.adjust(ctx.propertyId, 'GSMALL', 5n);
    await ctx.holders.adjust(ctx.propertyId, 'GLARGE', 500n);
    await ctx.holders.adjust(ctx.propertyId, 'GGONE', 10n);
    await ctx.holders.adjust(ctx.propertyId, 'GGONE', -10n);

    const res = await ctx.call(
      'GET',
      `/properties/${ctx.propertyId}/holders`,
      undefined,
      ctx.operator.token,
    );
    expect(res.body.data.map((h: { holder: string }) => h.holder)).toEqual(['GLARGE', 'GSMALL']);

    const forbidden = await ctx.call(
      'GET',
      `/properties/${ctx.propertyId}/holders`,
      undefined,
      ctx.investor.token,
    );
    expect(forbidden.status).toBe(403);
  });
});
