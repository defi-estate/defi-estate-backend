import { z } from 'zod';

/** Treat `KEY=` lines (as shipped in .env.example) as unset rather than as an empty value. */
const optional = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: optional(z.string().url()),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:3000'),
  STELLAR_NETWORK: z.enum(['testnet', 'mainnet']).default('testnet'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters long'),
  JWT_TTL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(24 * 60 * 60),
  OPERATOR_PUBLIC_KEY: optional(
    z.string().regex(/^G[A-Z2-7]{55}$/, 'OPERATOR_PUBLIC_KEY must be a valid Stellar public key'),
  ),
  STELLAR_ADMIN_SECRET: optional(z.string().min(1)),
  STELLAR_RPC_URL: optional(z.string().url()),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(120),
  // Honour X-Forwarded-For in the rate limiter. Only safe behind a proxy
  // that overwrites the header; see README "Configuration".
  TRUST_PROXY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  ),
  // S3-compatible storage for property image uploads. All optional so the API
  // still boots without storage configured; uploads fail at request time.
  S3_BUCKET: optional(z.string().min(1)),
  S3_ENDPOINT: optional(z.string().url()),
  S3_REGION: optional(z.string().min(1)),
  S3_ACCESS_KEY_ID: optional(z.string().min(1)),
  S3_SECRET_ACCESS_KEY: optional(z.string().min(1)),
  S3_PUBLIC_URL: optional(z.string().url()),
  REDIS_URL: optional(z.string().url()),
  EMAIL_PROVIDER: optional(z.enum(['resend', 'log'])),
  EMAIL_PROVIDER_KEY: optional(z.string().min(1)),
  EMAIL_FROM: z.string().min(1).default('notifications@defi-estate.example'),
  INDEXER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(15000),
});

export type ApiEnv = Omit<z.infer<typeof envSchema>, 'STELLAR_RPC_URL'> & {
  STELLAR_RPC_URL: string;
};

const DEFAULT_RPC_URLS: Record<ApiEnv['STELLAR_NETWORK'], string> = {
  testnet: 'https://soroban-testnet.stellar.org',
  mainnet: 'https://mainnet.sorobanrpc.com',
};

export function loadEnv(source: Record<string, string | undefined> = process.env): ApiEnv {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid API environment:\n${issues.join('\n')}`);
  }
  const data = parsed.data;
  return {
    ...data,
    STELLAR_RPC_URL: data.STELLAR_RPC_URL ?? DEFAULT_RPC_URLS[data.STELLAR_NETWORK],
  };
}

export function parseCorsOrigins(value: string): string[] {
  return value
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
}
