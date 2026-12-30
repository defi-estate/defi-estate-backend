import { Elysia } from 'elysia';
import { cors } from '@elysiajs/cors';
import { errorHandler } from './middleware/errorHandler';
import { requestLogger, type RequestLogEntry } from './middleware/requestLogger';
import { rateLimit } from './middleware/rateLimit';
import { idempotency, type IdempotencyStore } from './middleware/idempotency';
import { healthRoutes } from './routes/health';
import { authRoutes } from './routes/auth';
import { propertyRoutes } from './routes/properties';
import { kycRoutes } from './routes/kyc';
import { auditRoutes } from './routes/audit';
import { distributionRoutes } from './routes/distributions';
import type { AuthService } from './services/AuthService';
import type { AuditService } from './services/AuditService';
import type { ContractGateway } from './services/StellarService';
import type { DistributionService } from './services/DistributionService';
import type { NotificationQueue } from './services/NotificationService';
import type { StorageService } from './services/StorageService';
import type { PropertyRepository } from './repositories/PropertyRepository';
import type { KycRepository } from './repositories/KycRepository';
import type { TransactionRepository } from './repositories/TransactionRepository';
import type { HolderBalanceRepository } from './repositories/HolderBalanceRepository';

export interface AppDeps {
  auth: AuthService;
  properties: PropertyRepository;
  kyc: KycRepository;
  audit?: AuditService;
  transactions?: TransactionRepository;
  holders?: HolderBalanceRepository;
  contracts?: ContractGateway;
  storage?: StorageService;
  distributions?: DistributionService;
  notifications?: NotificationQueue;
  corsOrigins: string[];
  rateLimitPerMinute?: number;
  trustProxy?: boolean;
  idempotencyStore?: IdempotencyStore;
  pingDatabase?: () => Promise<void>;
  /** Replace the request log sink (tests pass a no-op). */
  logRequest?: (entry: RequestLogEntry) => void;
}

/** The API without the docs UI, so tests can build it cheaply from in-memory dependencies. */
export function createApp(deps: AppDeps) {
  const { auth, properties, kyc, audit, distributions } = deps;

  const app = new Elysia()
    // Before errorHandler: its onError must run to release the key when a handler throws.
    .use(idempotency({ store: deps.idempotencyStore }))
    .use(errorHandler)
    .use(cors({ origin: deps.corsOrigins }))
    .use(requestLogger(deps.logRequest))
    .use(rateLimit({ limitPerMinute: deps.rateLimitPerMinute, trustProxy: deps.trustProxy }))
    .use(healthRoutes({ pingDatabase: deps.pingDatabase }))
    .use(authRoutes(auth))
    .use(propertyRoutes(deps))
    .use(kycRoutes({ auth, kyc, audit, notifications: deps.notifications }));

  return app
    .use(audit ? auditRoutes({ auth, audit }) : new Elysia())
    .use(
      distributions ? distributionRoutes({ auth, properties, distributions, audit }) : new Elysia(),
    );
}

export type App = ReturnType<typeof createApp>;
