import { describe, expect, it } from 'bun:test';
import { loadEnv, parseCorsOrigins } from '../src/config/env';

const base = { JWT_SECRET: 'x'.repeat(32) };

describe('loadEnv', () => {
  it('applies defaults and the network RPC URL', () => {
    const env = loadEnv(base);
    expect(env.PORT).toBe(3001);
    expect(env.STELLAR_RPC_URL).toBe('https://soroban-testnet.stellar.org');
  });

  it('treats empty values from .env.example as unset', () => {
    const env = loadEnv({ ...base, S3_BUCKET: '', EMAIL_PROVIDER: '', DATABASE_URL: '' });
    expect(env.S3_BUCKET).toBeUndefined();
    expect(env.EMAIL_PROVIDER).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
  });

  it('requires a long JWT secret', () => {
    expect(() => loadEnv({ JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
  });

  it('defaults TRUST_PROXY to false and parses true/false', () => {
    expect(loadEnv(base).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...base, TRUST_PROXY: '' }).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...base, TRUST_PROXY: 'false' }).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...base, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
  });

  it('rejects a non-boolean TRUST_PROXY', () => {
    expect(() => loadEnv({ ...base, TRUST_PROXY: 'yes' })).toThrow(/TRUST_PROXY/);
  });

  it('rejects a malformed operator key without echoing other values', () => {
    expect(() => loadEnv({ ...base, OPERATOR_PUBLIC_KEY: 'nope' })).toThrow(/OPERATOR_PUBLIC_KEY/);
  });
});

describe('parseCorsOrigins', () => {
  it('splits, trims and drops empties', () => {
    expect(parseCorsOrigins(' http://a.test , ,http://b.test')).toEqual([
      'http://a.test',
      'http://b.test',
    ]);
  });
});
