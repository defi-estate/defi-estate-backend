/**
 * Integration tests for the Drizzle repositories. They run against
 * DATABASE_URL (migrated with `bun run db:migrate`) and are skipped when it
 * is unset. Every test works on rows it creates, so a shared database is fine.
 */
import { afterAll, describe, expect, it } from 'bun:test';
import { Keypair } from '@stellar/stellar-sdk';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../../src/db';
import { DrizzlePropertyRepository } from '../../src/repositories/PropertyRepository';
import { DrizzleKycRepository } from '../../src/repositories/KycRepository';
import { DrizzleUserRepository } from '../../src/repositories/UserRepository';
import { DrizzleHolderBalanceRepository } from '../../src/repositories/HolderBalanceRepository';
import { DrizzleDistributionRepository } from '../../src/repositories/DistributionRepository';
import { DrizzleTransactionRepository } from '../../src/repositories/TransactionRepository';
import { DrizzleIdempotencyStore } from '../../src/middleware/idempotency';
import { DrizzleAuditService } from '../../src/services/AuditService';
import { DrizzleNotificationService } from '../../src/services/NotificationService';
import { notifications, users } from '../../src/db/schema';
import { createPropertySchema, propertyQuerySchema } from '../../src/shared';
import { propertyPayload } from '../helpers';

const url = process.env.DATABASE_URL;
const suite = url ? describe : describe.skip;
const connection = url ? createDatabase(url) : undefined;
const db = connection?.db as NonNullable<typeof connection>['db'];

afterAll(async () => {
  await connection?.close();
});

const unique = () => crypto.randomUUID().slice(0, 8);

async function newProperty(overrides: Record<string, unknown> = {}) {
  const repo = new DrizzlePropertyRepository(db);
  return repo.create(createPropertySchema.parse({ ...propertyPayload, ...overrides }));
}

suite('DrizzlePropertyRepository', () => {
  const repo = () => new DrizzlePropertyRepository(db);

  it('creates, reads and updates with share price recalculation', async () => {
    const created = await newProperty({ name: `Create ${unique()}` });
    expect(created.sharePriceUsdCents).toBe(5000);
    expect(await repo().get(created.id)).toEqual(created);
    const updated = await repo().update(created.id, { valuationUsdCents: 80_000_000 });
    expect(updated?.sharePriceUsdCents).toBe(8000);
  });

  it('filters on the city inside the location json', async () => {
    const city = `City${unique()}`;
    const match = await newProperty({ location: { ...propertyPayload.location, city } });
    await newProperty();
    const page = await repo().list(propertyQuerySchema.parse({ city: city.toLowerCase() }));
    expect(page.items.map((p) => p.id)).toEqual([match.id]);
    expect(page.totalPages).toBe(1);
  });

  it('enforces status transitions', async () => {
    const created = await newProperty();
    await expect(repo().update(created.id, { status: 'archived' })).rejects.toThrow(
      /Cannot transition/,
    );
  });

  it('stores images', async () => {
    const created = await newProperty();
    await repo().addImage(created.id, {
      storageKey: 'k',
      url: 'https://cdn.test/k',
      contentType: 'image/png',
      sizeBytes: 10,
    });
    expect(await repo().listImages(created.id)).toHaveLength(1);
  });
});

suite('DrizzleUserRepository and DrizzleKycRepository', () => {
  it('registers once, promotes, and reviews KYC only while pending', async () => {
    const users = new DrizzleUserRepository(db);
    const kyc = new DrizzleKycRepository(db);
    const key = Keypair.random().publicKey();

    expect((await users.ensure(key)).role).toBe('investor');
    expect((await users.ensure(key)).role).toBe('investor');
    expect((await users.setRole(key, 'operator')).role).toBe('operator');

    const submission = await kyc.create(key);
    expect((await kyc.latestForUser(key))?.id).toBe(submission.id);
    const reviewed = await kyc.review(submission.id, {
      status: 'approved',
      reviewedBy: key,
      notes: null,
    });
    expect(reviewed?.status).toBe('approved');
    expect(
      await kyc.review(submission.id, { status: 'rejected', reviewedBy: key, notes: null }),
    ).toBeNull();
  });
});

suite('DrizzleHolderBalanceRepository', () => {
  it('adjusts balances atomically with i128-sized values and floors at zero', async () => {
    const property = await newProperty();
    const holders = new DrizzleHolderBalanceRepository(db);
    const big = 10n ** 30n;
    await Promise.all([
      holders.adjust(property.id, 'GA', big),
      holders.adjust(property.id, 'GA', big),
      holders.adjust(property.id, 'GB', 5n),
    ]);
    await holders.adjust(property.id, 'GB', -50n);
    const list = await holders.listByProperty(property.id);
    expect(list.map((h) => [h.holder, h.balance])).toEqual([['GA', (2n * big).toString()]]);
  });
});

suite('DrizzleDistributionRepository and DrizzleTransactionRepository', () => {
  it('allows one distribution per period and records transactions', async () => {
    const property = await newProperty();
    const distributions = new DrizzleDistributionRepository(db);
    const input = {
      propertyId: property.id,
      period: '2026-11',
      grossAmount: '100',
      snapshotLedger: 1,
      allocations: { GA: '100' },
    };
    const first = await distributions.create(input);
    expect(first?.status).toBe('pending');
    expect(await distributions.create(input)).toBeNull();
    const done = await distributions.update(first!.id, { status: 'completed', txHashes: ['h'] });
    expect(done.txHashes).toEqual(['h']);

    const transactions = new DrizzleTransactionRepository(db);
    const tx = await transactions.create({
      propertyId: property.id,
      kind: 'mint',
      walletAddress: 'GA',
    });
    const completed = await transactions.complete(tx.id, { status: 'confirmed', txHash: 'abc' });
    expect(completed.txHash).toBe('abc');
  });
});

suite('DrizzleAuditService and DrizzleIdempotencyStore', () => {
  it('logs and lists audit entries with bigint-safe snapshots', async () => {
    const audit = new DrizzleAuditService(db);
    const entityId = crypto.randomUUID();
    await audit.log({
      actor: 'GA',
      action: 'test.action',
      entityType: 'test',
      entityId,
      after: { amount: 5n },
    });
    const page = await audit.list({ page: 1, pageSize: 5, entityId });
    expect(page.items[0]?.after).toEqual({ amount: '5' });
  });

  it('stores and expires idempotency records', async () => {
    const store = new DrizzleIdempotencyStore(db);
    const key = unique();
    await store.put({
      key,
      route: '/x',
      requestHash: 'h',
      statusCode: 201,
      response: { ok: true },
      expiresAt: new Date(Date.now() - 1000),
    });
    expect((await store.get(key, '/x'))?.statusCode).toBe(201);
    await store.deleteExpired(new Date());
    expect(await store.get(key, '/x')).toBeNull();
  });
});

suite('DrizzleNotificationService', () => {
  it('sends due notifications and backs off on failure', async () => {
    const withEmail = Keypair.random().publicKey();
    const withoutEmail = Keypair.random().publicKey();
    await db
      .insert(users)
      .values([
        { publicKey: withEmail, email: 'investor@example.test' },
        { publicKey: withoutEmail },
      ]);

    const sent: string[] = [];
    const service = new DrizzleNotificationService(
      db,
      { send: async (message) => void sent.push(message.to) },
      { warn: () => {}, error: () => {} },
    );
    const payload = { decision: 'approved' };
    await service.enqueue({ recipient: withEmail, type: 'kyc_decision', payload });
    await service.enqueue({ recipient: withoutEmail, type: 'kyc_decision', payload });

    await service.processPending(500);
    expect(sent).toContain('investor@example.test');

    const [ok] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.recipient, withEmail));
    expect(ok?.status).toBe('sent');
    const [failed] = await db
      .select()
      .from(notifications)
      .where(eq(notifications.recipient, withoutEmail));
    expect(failed).toMatchObject({ status: 'pending', attempts: 1 });
    expect(failed!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000);
  });
});
