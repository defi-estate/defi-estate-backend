import { swagger } from '@elysiajs/swagger';
import { createApp } from './app';
import { loadEnv, parseCorsOrigins } from './config/env';
import { createDatabase } from './db';
import { getNetworkConfig } from './shared';
import {
  DrizzlePropertyRepository,
  InMemoryPropertyRepository,
  type PropertyRepository,
} from './repositories/PropertyRepository';
import { CachedPropertyRepository } from './repositories/CachedPropertyRepository';
import { DrizzleUserRepository, InMemoryUserRepository } from './repositories/UserRepository';
import { DrizzleKycRepository, InMemoryKycRepository } from './repositories/KycRepository';
import { DrizzleTransactionRepository } from './repositories/TransactionRepository';
import { DrizzleHolderBalanceRepository } from './repositories/HolderBalanceRepository';
import { DrizzleDistributionRepository } from './repositories/DistributionRepository';
import { DrizzleIdempotencyStore, InMemoryIdempotencyStore } from './middleware/idempotency';
import { AuthService } from './services/AuthService';
import { DrizzleAuditService, InMemoryAuditService } from './services/AuditService';
import { createCacheService } from './services/CacheService';
import { DistributionService } from './services/DistributionService';
import {
  DrizzleNotificationService,
  LogEmailProvider,
  ResendEmailProvider,
} from './services/NotificationService';
import { StellarService } from './services/StellarService';
import { S3StorageService } from './services/StorageService';
import { EventIndexer } from './workers/eventIndexer';
import { NotificationWorker } from './workers/notificationWorker';

const env = loadEnv();
const network = getNetworkConfig(env.STELLAR_NETWORK);
const connection = env.DATABASE_URL ? createDatabase(env.DATABASE_URL) : undefined;
const db = connection?.db;

if (!db) {
  console.warn('DATABASE_URL is not set: using in-memory repositories, data will not persist');
}

const users = db ? new DrizzleUserRepository(db) : new InMemoryUserRepository();
if (env.OPERATOR_PUBLIC_KEY) {
  await users.setRole(env.OPERATOR_PUBLIC_KEY, 'operator');
}

const cache = env.REDIS_URL ? createCacheService(env.REDIS_URL) : undefined;
let properties: PropertyRepository = db
  ? new DrizzlePropertyRepository(db)
  : new InMemoryPropertyRepository();
if (cache) {
  properties = new CachedPropertyRepository(properties, cache);
} else {
  console.warn('REDIS_URL is not set: property reads will not be cached');
}

const contracts = env.STELLAR_ADMIN_SECRET
  ? new StellarService({
      rpcUrl: env.STELLAR_RPC_URL,
      networkPassphrase: network.networkPassphrase,
      adminSecret: env.STELLAR_ADMIN_SECRET,
    })
  : undefined;
if (!contracts) {
  console.warn('STELLAR_ADMIN_SECRET is not set: whitelist, mint and distribute are disabled');
}

const emailProvider =
  env.EMAIL_PROVIDER === 'resend' && env.EMAIL_PROVIDER_KEY
    ? new ResendEmailProvider(env.EMAIL_PROVIDER_KEY, env.EMAIL_FROM)
    : env.EMAIL_PROVIDER === 'log'
      ? new LogEmailProvider()
      : undefined;
const notifications =
  db && emailProvider ? new DrizzleNotificationService(db, emailProvider) : undefined;

const holders = db ? new DrizzleHolderBalanceRepository(db) : undefined;
const distributorContractId = network.contracts.yieldDistributor;
const distributions =
  db && holders && contracts && distributorContractId
    ? new DistributionService({
        distributions: new DrizzleDistributionRepository(db),
        balances: holders,
        contracts,
        distributorContractId,
        notifications,
      })
    : undefined;

const server = createApp({
  auth: new AuthService({ users, jwtSecret: env.JWT_SECRET, tokenTtlSeconds: env.JWT_TTL_SECONDS }),
  properties,
  kyc: db ? new DrizzleKycRepository(db) : new InMemoryKycRepository(),
  audit: db ? new DrizzleAuditService(db) : new InMemoryAuditService(),
  transactions: db ? new DrizzleTransactionRepository(db) : undefined,
  holders,
  contracts,
  storage: env.S3_BUCKET
    ? new S3StorageService({
        bucket: env.S3_BUCKET,
        endpoint: env.S3_ENDPOINT,
        region: env.S3_REGION,
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        publicUrl: env.S3_PUBLIC_URL,
      })
    : undefined,
  distributions,
  notifications,
  corsOrigins: parseCorsOrigins(env.CORS_ALLOWED_ORIGINS),
  rateLimitPerMinute: env.RATE_LIMIT_PER_MINUTE,
  trustProxy: env.TRUST_PROXY,
  idempotencyStore: db ? new DrizzleIdempotencyStore(db) : new InMemoryIdempotencyStore(),
  pingDatabase: connection?.ping,
})
  .use(
    swagger({
      path: '/docs',
      documentation: {
        info: {
          title: 'defi-estate API',
          version: '0.1.0',
          description: 'Real estate tokenization and rental yield platform on Stellar',
        },
        tags: [
          { name: 'Health', description: 'Service health' },
          { name: 'Auth', description: 'Wallet sign-in' },
          { name: 'Properties', description: 'Property listings and tokenization' },
          { name: 'KYC', description: 'Investor verification' },
          { name: 'Distributions', description: 'Rental yield payouts' },
          { name: 'Audit', description: 'Operator action log' },
        ],
        components: {
          securitySchemes: {
            bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          },
        },
      },
    }),
  )
  .listen(env.PORT);

const indexer = db
  ? new EventIndexer({ db, rpcUrl: env.STELLAR_RPC_URL, intervalMs: env.INDEXER_POLL_INTERVAL_MS })
  : undefined;
indexer?.start();

const notificationWorker = notifications ? new NotificationWorker(notifications) : undefined;
if (notificationWorker) {
  notificationWorker.start();
} else {
  console.warn('EMAIL_PROVIDER or DATABASE_URL is not set: notifications will not be sent');
}

console.info(`defi-estate API listening on http://localhost:${env.PORT} (docs at /docs)`);

const SHUTDOWN_TIMEOUT_MS = 10_000;
let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.info(`Received ${signal}: starting graceful shutdown`);

  const force = setTimeout(() => {
    console.error(`Shutdown did not finish within ${SHUTDOWN_TIMEOUT_MS}ms, exiting`);
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  force.unref();

  try {
    await server.stop();
    await Promise.all([indexer?.stop(), notificationWorker?.stop()]);
    await cache?.close();
    await connection?.close();
    console.info('Graceful shutdown complete');
    process.exit(0);
  } catch (error) {
    console.error('Error during graceful shutdown', error);
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
