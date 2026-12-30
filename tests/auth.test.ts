import { createHash } from 'node:crypto';
import { describe, expect, it } from 'bun:test';
import { Keypair } from '@stellar/stellar-sdk';
import { AuthService, verifySignature } from '../src/services/AuthService';
import { InMemoryIdempotencyStore } from '../src/middleware/idempotency';
import { InMemoryUserRepository } from '../src/repositories/UserRepository';
import { buildTestApp, JWT_SECRET } from './helpers';

describe('wallet sign-in', () => {
  it('issues a token for a correctly signed nonce and resolves /auth/me', async () => {
    const { call, signIn } = buildTestApp();
    const { token, keypair } = await signIn();
    const me = await call('GET', '/auth/me', undefined, token);
    expect(me.status).toBe(200);
    expect(me.body).toEqual({
      success: true,
      data: { publicKey: keypair.publicKey(), role: 'investor' },
    });
  });

  it('rejects a signature from a different key', async () => {
    const { call } = buildTestApp();
    const owner = Keypair.random();
    const attacker = Keypair.random();
    const { body } = await call('POST', '/auth/challenge', { publicKey: owner.publicKey() });
    const res = await call('POST', '/auth/verify', {
      publicKey: owner.publicKey(),
      nonce: body.data.nonce,
      signature: attacker.sign(Buffer.from(body.data.nonce)).toString('base64'),
    });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('accepts a SEP-53 wallet signature, as Freighter signMessage produces', async () => {
    const { call } = buildTestApp();
    const keypair = Keypair.random();
    const { body } = await call('POST', '/auth/challenge', { publicKey: keypair.publicKey() });
    const hash = createHash('sha256')
      .update(`Stellar Signed Message:\n${body.data.nonce}`)
      .digest();
    const res = await call('POST', '/auth/verify', {
      publicKey: keypair.publicKey(),
      nonce: body.data.nonce,
      signature: keypair.sign(hash).toString('base64'),
    });
    expect(res.status).toBe(200);
  });

  it('matches the SEP-53 test vector', () => {
    const address = 'GBXFXNDLV4LSWA4VB7YIL5GBD7BVNR22SGBTDKMO2SBZZHDXSKZYCP7L';
    const signature =
      'fO5dbYhXUhBMhe6kId/cuVq/AfEnHRHEvsP8vXh03M1uLpi5e46yO2Q8rEBzu3feXQewcQE5GArp88u6ePK6BA==';
    expect(verifySignature(address, 'Hello, World!', signature)).toBe(true);
    expect(verifySignature(address, 'Hello, world!', signature)).toBe(false);
  });

  it('consumes a nonce on first use', async () => {
    const { call } = buildTestApp();
    const keypair = Keypair.random();
    const { body } = await call('POST', '/auth/challenge', { publicKey: keypair.publicKey() });
    const verify = {
      publicKey: keypair.publicKey(),
      nonce: body.data.nonce,
      signature: keypair.sign(Buffer.from(body.data.nonce)).toString('base64'),
    };
    expect((await call('POST', '/auth/verify', verify)).status).toBe(200);
    expect((await call('POST', '/auth/verify', verify)).status).toBe(401);
  });

  it('rejects an expired challenge', async () => {
    let now = 1_000_000;
    const auth = new AuthService({
      users: new InMemoryUserRepository(),
      jwtSecret: JWT_SECRET,
      challengeTtlMs: 1000,
      now: () => now,
    });
    const keypair = Keypair.random();
    const { nonce } = auth.createChallenge(keypair.publicKey());
    now += 1001;
    await expect(
      auth.verify({
        publicKey: keypair.publicKey(),
        nonce,
        signature: keypair.sign(Buffer.from(nonce)).toString('base64'),
      }),
    ).rejects.toThrow('Challenge expired');
  });

  it('validates the public key format', async () => {
    const { call } = buildTestApp();
    const res = await call('POST', '/auth/challenge', { publicKey: 'not-a-key' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('treats a tampered or foreign token as anonymous', async () => {
    const { call, signIn } = buildTestApp();
    const { token } = await signIn();
    expect((await call('GET', '/auth/me', undefined, `${token}x`)).status).toBe(401);

    const other = buildTestApp({
      auth: new AuthService({
        users: new InMemoryUserRepository(),
        jwtSecret: 'a-completely-different-secret-of-32+chars',
      }),
    });
    expect((await other.call('GET', '/auth/me', undefined, token)).status).toBe(401);
  });

  it('reads the role per request, so promotion applies without a new token', async () => {
    const { call, signIn, users } = buildTestApp();
    const { token, keypair } = await signIn();
    await users.setRole(keypair.publicKey(), 'operator');
    const me = await call('GET', '/auth/me', undefined, token);
    expect(me.body.data.role).toBe('operator');
  });

  it('caps outstanding challenges', () => {
    const auth = new AuthService({
      users: new InMemoryUserRepository(),
      jwtSecret: JWT_SECRET,
      maxPendingChallenges: 2,
    });
    auth.createChallenge(Keypair.random().publicKey());
    auth.createChallenge(Keypair.random().publicKey());
    expect(() => auth.createChallenge(Keypair.random().publicKey())).toThrow(/Too many/);
  });
});

describe('plugin wiring', () => {
  it('boots with dependencies that hold cyclic references, like a database client', async () => {
    const users = new InMemoryUserRepository() as InMemoryUserRepository & { self?: unknown };
    users.self = users;
    const store = new InMemoryIdempotencyStore() as InMemoryIdempotencyStore & { self?: unknown };
    store.self = store;
    const ctx = buildTestApp({
      auth: new AuthService({ users, jwtSecret: JWT_SECRET }),
      idempotencyStore: store,
    });
    expect((await ctx.call('GET', '/health')).status).toBe(200);
  });
});
