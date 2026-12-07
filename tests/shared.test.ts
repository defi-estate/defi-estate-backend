import { describe, expect, it } from 'bun:test';
import {
  computeSharePriceUsdCents,
  createDistributionSchema,
  createPropertySchema,
  getContractId,
  getNetworkConfig,
  kycListQuerySchema,
  kycReviewSchema,
  mintSchema,
  toPage,
} from '../src/shared';

const valid = {
  name: 'Lekki Garden Apartments',
  type: 'residential',
  location: { address: '12 Admiralty Way', city: 'Lagos', country: 'NG' },
  valuationUsdCents: 50_000_000,
  totalShares: 10_000,
  expectedYieldBps: 750,
};

describe('createPropertySchema', () => {
  it('accepts a valid property and applies defaults', () => {
    const parsed = createPropertySchema.parse(valid);
    expect(parsed.description).toBe('');
    expect(parsed.imageUrl).toBeNull();
  });

  it('rejects a yield above 100%', () => {
    expect(createPropertySchema.safeParse({ ...valid, expectedYieldBps: 10_001 }).success).toBe(
      false,
    );
  });

  it('rejects a non ISO country code', () => {
    const bad = { ...valid, location: { ...valid.location, country: 'Nigeria' } };
    expect(createPropertySchema.safeParse(bad).success).toBe(false);
  });
});

describe('computeSharePriceUsdCents', () => {
  it('rounds down', () => {
    expect(computeSharePriceUsdCents(1000, 3)).toBe(333);
  });

  it('rejects zero shares', () => {
    expect(() => computeSharePriceUsdCents(1000, 0)).toThrow();
  });
});

describe('contract registry', () => {
  it('exposes network config', () => {
    expect(getNetworkConfig('testnet').networkPassphrase).toContain('Test SDF');
  });

  it('throws for an undeployed contract', () => {
    expect(() => getContractId('testnet', 'propertyToken')).toThrow(/no deployment/);
  });
});

describe('toPage', () => {
  it('derives totalPages', () => {
    expect(toPage([], 1, 20, 41).totalPages).toBe(3);
    expect(toPage([], 1, 20, 0).totalPages).toBe(0);
  });
});

describe('token schemas', () => {
  const wallet = `G${'A'.repeat(55)}`;

  it('keeps mint amounts as exact integer strings', () => {
    const amount = '170141183460469231731687303715884105727';
    expect(mintSchema.parse({ walletAddress: wallet, amount }).amount).toBe(amount);
    expect(mintSchema.safeParse({ walletAddress: wallet, amount: '01' }).success).toBe(false);
  });

  it('requires a YYYY-MM distribution period', () => {
    const ok = { period: '2026-11', grossAmount: '10', snapshotLedger: 1 };
    expect(createDistributionSchema.safeParse(ok).success).toBe(true);
    expect(createDistributionSchema.safeParse({ ...ok, period: '2026-13' }).success).toBe(false);
  });
});

describe('kyc schemas', () => {
  it('defaults the list filter to pending and notes to null', () => {
    expect(kycListQuerySchema.parse({})).toEqual({ status: 'pending' });
    expect(kycReviewSchema.parse({ status: 'approved' }).notes).toBeNull();
  });
});

describe('amount bounds', () => {
  it('rejects amounts above the i128 maximum', () => {
    const wallet = `G${'A'.repeat(55)}`;
    const tooBig = '170141183460469231731687303715884105728';
    expect(mintSchema.safeParse({ walletAddress: wallet, amount: tooBig }).success).toBe(false);
  });
});
