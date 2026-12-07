import { describe, expect, it } from 'bun:test';
import { buildTestApp } from './helpers';

describe('KYC', () => {
  it('lets an investor submit once and see their submission', async () => {
    const { call, signIn } = buildTestApp();
    const { token, keypair } = await signIn('investor');

    const submitted = await call('POST', '/kyc', undefined, token);
    expect(submitted.status).toBe(201);
    expect(submitted.body.data).toMatchObject({ userId: keypair.publicKey(), status: 'pending' });

    const again = await call('POST', '/kyc', undefined, token);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('KYC_ALREADY_SUBMITTED');

    const mine = await call('GET', '/kyc/me', undefined, token);
    expect(mine.body.data.id).toBe(submitted.body.data.id);
  });

  it('only lets operators list and review', async () => {
    const { call, signIn } = buildTestApp();
    const investor = await signIn('investor');
    const id = (await call('POST', '/kyc', undefined, investor.token)).body.data.id;

    expect((await call('GET', '/kyc', undefined, investor.token)).status).toBe(403);
    expect(
      (await call('POST', `/kyc/${id}/review`, { status: 'approved' }, investor.token)).status,
    ).toBe(403);
  });

  it('approves a submission, audits it and queues a notification', async () => {
    const { call, signIn, audit, notifications } = buildTestApp();
    const investor = await signIn('investor');
    const operator = await signIn('operator');
    const id = (await call('POST', '/kyc', undefined, investor.token)).body.data.id;

    const pending = await call('GET', '/kyc?status=pending', undefined, operator.token);
    expect(pending.body.data.map((s: { id: string }) => s.id)).toEqual([id]);

    const reviewed = await call(
      'POST',
      `/kyc/${id}/review`,
      { status: 'approved', notes: 'Documents verified' },
      operator.token,
    );
    expect(reviewed.status).toBe(200);
    expect(reviewed.body.data).toMatchObject({
      status: 'approved',
      reviewedBy: operator.keypair.publicKey(),
      notes: 'Documents verified',
    });

    const log = await audit.list({ page: 1, pageSize: 10, entityId: id });
    expect(log.items[0]?.action).toBe('kyc.review');
    expect(notifications.items).toEqual([
      {
        recipient: investor.keypair.publicKey(),
        type: 'kyc_decision',
        payload: { submissionId: id, decision: 'approved', notes: 'Documents verified' },
      },
    ]);
  });

  it('refuses to review the same submission twice', async () => {
    const { call, signIn } = buildTestApp();
    const investor = await signIn('investor');
    const operator = await signIn('operator');
    const id = (await call('POST', '/kyc', undefined, investor.token)).body.data.id;
    await call('POST', `/kyc/${id}/review`, { status: 'rejected' }, operator.token);
    const second = await call('POST', `/kyc/${id}/review`, { status: 'approved' }, operator.token);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('KYC_ALREADY_REVIEWED');
  });

  it('allows resubmission after a rejection', async () => {
    const { call, signIn } = buildTestApp();
    const investor = await signIn('investor');
    const operator = await signIn('operator');
    const id = (await call('POST', '/kyc', undefined, investor.token)).body.data.id;
    await call('POST', `/kyc/${id}/review`, { status: 'rejected' }, operator.token);
    expect((await call('POST', '/kyc', undefined, investor.token)).status).toBe(201);
  });

  it('rejects an invalid decision', async () => {
    const { call, signIn } = buildTestApp();
    const investor = await signIn('investor');
    const operator = await signIn('operator');
    const id = (await call('POST', '/kyc', undefined, investor.token)).body.data.id;
    const res = await call('POST', `/kyc/${id}/review`, { status: 'pending' }, operator.token);
    expect(res.status).toBe(400);
  });
});
