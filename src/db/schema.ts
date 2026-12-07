import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  DISTRIBUTION_STATUSES,
  KYC_STATUSES,
  PROPERTY_STATUSES,
  PROPERTY_TYPES,
  TRANSACTION_KINDS,
  TRANSACTION_STATUSES,
} from '../shared';

export const propertyStatus = pgEnum('property_status', PROPERTY_STATUSES);
export const propertyType = pgEnum('property_type', PROPERTY_TYPES);

export const userRole = pgEnum('user_role', ['investor', 'operator']);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  publicKey: text('public_key').notNull().unique(),
  email: text('email'),
  role: userRole('role').notNull().default('investor'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const kycStatus = pgEnum('kyc_status', KYC_STATUSES);

export const properties = pgTable(
  'properties',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    type: propertyType('type').notNull(),
    status: propertyStatus('status').notNull().default('draft'),
    location: jsonb('location')
      .$type<{ address: string; city: string; country: string }>()
      .notNull(),
    valuationUsdCents: integer('valuation_usd_cents').notNull(),
    totalShares: integer('total_shares').notNull(),
    sharePriceUsdCents: integer('share_price_usd_cents').notNull(),
    expectedYieldBps: integer('expected_yield_bps').notNull(),
    tokenContractId: text('token_contract_id'),
    imageUrl: text('image_url'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('properties_status_idx').on(table.status),
    index('properties_created_at_idx').on(table.createdAt),
  ],
);

/** KYC submissions are keyed by the investor's Stellar public key, the identity the API authenticates. */
export const kycSubmissions = pgTable(
  'kyc_submissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_public_key').notNull(),
    status: kycStatus('status').notNull().default('pending'),
    reviewedBy: text('reviewed_by'),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    notes: text('notes'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('kyc_submissions_user_idx').on(table.userId),
    index('kyc_submissions_status_idx').on(table.status),
  ],
);

export const propertyImages = pgTable('property_images', {
  id: uuid('id').primaryKey().defaultRandom(),
  propertyId: uuid('property_id')
    .notNull()
    .references(() => properties.id, { onDelete: 'cascade' }),
  storageKey: text('storage_key').notNull(),
  url: text('url').notNull(),
  contentType: text('content_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type PropertyImageRow = typeof propertyImages.$inferSelect;
export type NewPropertyImageRow = typeof propertyImages.$inferInsert;

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    key: text('key').notNull(),
    route: text('route').notNull(),
    requestHash: text('request_hash').notNull(),
    statusCode: integer('status_code').notNull(),
    response: jsonb('response').$type<unknown>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.key, table.route] })],
);

export type IdempotencyKeyRow = typeof idempotencyKeys.$inferSelect;
export type NewIdempotencyKeyRow = typeof idempotencyKeys.$inferInsert;

/** Append-only record of operator actions. `actor` is the operator's Stellar public key. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actor: text('actor').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    before: jsonb('before').$type<unknown>(),
    after: jsonb('after').$type<unknown>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('audit_log_entity_idx').on(table.entityType, table.entityId)],
);

export type PropertyRow = typeof properties.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type KycSubmissionRow = typeof kycSubmissions.$inferSelect;
export type AuditEntryRow = typeof auditLog.$inferSelect;
export type NewAuditEntryRow = typeof auditLog.$inferInsert;

export const distributionStatus = pgEnum('distribution_status', DISTRIBUTION_STATUSES);

export const distributions = pgTable(
  'distributions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    propertyId: uuid('property_id')
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    period: text('period').notNull(),
    grossAmount: text('gross_amount').notNull(),
    snapshotLedger: integer('snapshot_ledger').notNull(),
    allocations: jsonb('allocations').$type<Record<string, string>>().notNull(),
    txHashes: jsonb('tx_hashes').$type<string[]>().notNull().default([]),
    status: distributionStatus('status').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // One distribution per property and period, so a retried request cannot pay holders twice.
  (table) => [uniqueIndex('distributions_property_period_idx').on(table.propertyId, table.period)],
);

export type DistributionRow = typeof distributions.$inferSelect;
export type NewDistributionRow = typeof distributions.$inferInsert;

export const transactionKind = pgEnum('transaction_kind', TRANSACTION_KINDS);
export const transactionStatus = pgEnum('transaction_status', TRANSACTION_STATUSES);

export const transactions = pgTable('transactions', {
  id: uuid('id').primaryKey().defaultRandom(),
  distributionId: uuid('distribution_id').references(() => distributions.id, {
    onDelete: 'cascade',
  }),
  propertyId: uuid('property_id')
    .notNull()
    .references(() => properties.id, { onDelete: 'cascade' }),
  kind: transactionKind('kind').notNull(),
  walletAddress: text('wallet_address'),
  txHash: text('tx_hash'),
  status: transactionStatus('status').notNull().default('pending'),
  batchIndex: integer('batch_index'),
  holderCount: integer('holder_count'),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type TransactionRow = typeof transactions.$inferSelect;
export type NewTransactionRow = typeof transactions.$inferInsert;

export const NOTIFICATION_STATUSES = ['pending', 'sent', 'failed'] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

export const notificationStatus = pgEnum('notification_status', NOTIFICATION_STATUSES);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Recipient's Stellar public key; the email address is looked up in `users` at send time. */
    recipient: text('recipient').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: notificationStatus('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('notifications_due_idx').on(table.status, table.nextAttemptAt)],
);

export type NotificationRow = typeof notifications.$inferSelect;
export type NewNotificationRow = typeof notifications.$inferInsert;

export const contractEvents = pgTable('contract_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  propertyId: uuid('property_id')
    .notNull()
    .references(() => properties.id, { onDelete: 'cascade' }),
  contractId: text('contract_id').notNull(),
  eventId: text('event_id').notNull().unique(),
  ledger: integer('ledger').notNull(),
  type: text('type').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type ContractEventRow = typeof contractEvents.$inferSelect;
export type NewContractEventRow = typeof contractEvents.$inferInsert;

export const holderBalances = pgTable(
  'holder_balances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    propertyId: uuid('property_id')
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    holder: text('holder').notNull(),
    balance: text('balance').notNull().default('0'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('holder_balances_property_holder_idx').on(table.propertyId, table.holder),
  ],
);

export type HolderBalanceRow = typeof holderBalances.$inferSelect;
export type NewHolderBalanceRow = typeof holderBalances.$inferInsert;

export const indexerCursors = pgTable('indexer_cursors', {
  id: uuid('id').primaryKey().defaultRandom(),
  contractId: text('contract_id').notNull().unique(),
  lastLedger: integer('last_ledger').notNull().default(0),
  /** Soroban RPC paging token of the last processed event, so a restart resumes mid-ledger. */
  lastPagingToken: text('last_paging_token'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type IndexerCursorRow = typeof indexerCursors.$inferSelect;
export type NewIndexerCursorRow = typeof indexerCursors.$inferInsert;
