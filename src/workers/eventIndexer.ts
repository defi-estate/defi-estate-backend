import { rpc, scValToNative, type xdr } from '@stellar/stellar-sdk';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Database } from '../db';
import { contractEvents, indexerCursors, properties } from '../db/schema';
import { DrizzleHolderBalanceRepository } from '../repositories/HolderBalanceRepository';

/** ~24h of ledgers at 5s each: how far back a contract with no cursor starts. */
const INITIAL_LOOKBACK_LEDGERS = 17_280;
const PAGE_LIMIT = 100;

export interface TokenEvent {
  name: string;
  from?: string;
  to?: string;
  amount?: bigint;
}

export interface BalanceChange {
  holder: string;
  delta: bigint;
}

function native(value: xdr.ScVal | undefined): unknown {
  if (!value) return undefined;
  try {
    return scValToNative(value);
  } catch {
    return undefined;
  }
}

function asAmount(value: unknown): bigint | undefined {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isInteger(value)) return BigInt(value);
  if (value && typeof value === 'object' && 'amount' in value) {
    return asAmount((value as { amount: unknown }).amount);
  }
  return undefined;
}

const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);

/**
 * Decodes a property-token event. Token events are `#[contractevent]`
 * structs: topics are `[name, ...#[topic] fields]` and data is a map of the
 * remaining fields, e.g. `["transfer", from, to]` with `{ amount }`.
 */
export function decodeTokenEvent(
  event: Pick<rpc.Api.EventResponse, 'topic' | 'value'>,
): TokenEvent {
  const [name, ...rest] = event.topic.map(native);
  const amount = asAmount(native(event.value));
  switch (name) {
    case 'mint':
      return { name, to: asString(rest[0]), amount };
    case 'burn':
      return { name, from: asString(rest[0]), amount };
    case 'transfer':
      return { name, from: asString(rest[0]), to: asString(rest[1]), amount };
    default:
      return { name: typeof name === 'string' ? name : 'unknown' };
  }
}

export function balanceChanges(event: TokenEvent): BalanceChange[] {
  if (event.amount === undefined || event.amount <= 0n) return [];
  const changes: BalanceChange[] = [];
  if (event.from) changes.push({ holder: event.from, delta: -event.amount });
  if (event.to) changes.push({ holder: event.to, delta: event.amount });
  return changes;
}

export type EventRpcClient = Pick<rpc.Server, 'getEvents' | 'getLatestLedger'>;

export interface EventIndexerOptions {
  db: Database;
  rpcUrl?: string;
  rpcClient?: EventRpcClient;
  intervalMs?: number;
  logger?: Pick<Console, 'info' | 'error'>;
}

/**
 * Polls Soroban RPC for property-token events, stores each event once and
 * keeps holder_balances in step. Each page is applied in one transaction
 * together with its cursor, so restarts neither skip nor double-count events.
 */
export class EventIndexer {
  private readonly db: Database;
  private readonly rpc: EventRpcClient;
  private readonly intervalMs: number;
  private readonly logger: Pick<Console, 'info' | 'error'>;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  /** Set by stop() so an in-flight pass ends after its current contract. */
  private stopping = false;
  private inFlight: Promise<void> | null = null;

  constructor(options: EventIndexerOptions) {
    if (!options.rpcClient && !options.rpcUrl) throw new Error('rpcUrl or rpcClient is required');
    this.db = options.db;
    this.rpc =
      options.rpcClient ??
      new rpc.Server(options.rpcUrl!, { allowHttp: options.rpcUrl!.startsWith('http://') });
    this.intervalMs = options.intervalMs ?? 15_000;
    this.logger = options.logger ?? console;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.stopping = false;
    this.logger.info(`[eventIndexer] started (interval=${this.intervalMs}ms)`);
    this.schedule(0);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.inFlight?.catch(() => undefined);
    this.logger.info('[eventIndexer] stopped');
  }

  /** One pass over every tokenized property. A failing contract does not stop the others. */
  async runOnce(): Promise<void> {
    const tokenized = await this.db
      .select({ id: properties.id, contractId: properties.tokenContractId })
      .from(properties)
      .where(and(eq(properties.status, 'tokenized'), isNotNull(properties.tokenContractId)));

    for (const { id, contractId } of tokenized) {
      if (this.stopping) break;
      try {
        await this.indexContract(id, contractId!);
      } catch (error) {
        this.logger.error(`[eventIndexer] failed to index ${contractId}`, error);
      }
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.runOnce()
        .catch((error) => this.logger.error('[eventIndexer] pass failed', error))
        .finally(() => {
          this.inFlight = null;
          this.schedule(this.intervalMs);
        });
    }, delayMs);
    this.timer.unref?.();
  }

  private async indexContract(propertyId: string, contractId: string): Promise<void> {
    const [cursor] = await this.db
      .select()
      .from(indexerCursors)
      .where(eq(indexerCursors.contractId, contractId));

    let pagingToken = cursor?.lastPagingToken ?? undefined;
    let startLedger: number | undefined;
    if (!pagingToken) {
      const latest = await this.rpc.getLatestLedger();
      startLedger = Math.max(
        1,
        cursor?.lastLedger ? cursor.lastLedger + 1 : latest.sequence - INITIAL_LOOKBACK_LEDGERS,
      );
    }

    for (;;) {
      const filters: rpc.Api.EventFilter[] = [{ type: 'contract', contractIds: [contractId] }];
      const page = await this.rpc.getEvents(
        pagingToken
          ? { filters, cursor: pagingToken, limit: PAGE_LIMIT }
          : { filters, startLedger, limit: PAGE_LIMIT },
      );

      const nextToken = page.cursor || page.events.at(-1)?.pagingToken;
      await this.db.transaction(async (tx) => {
        const holders = new DrizzleHolderBalanceRepository(tx);
        let lastLedger = cursor?.lastLedger ?? 0;
        for (const event of page.events) {
          const decoded = decodeTokenEvent(event);
          const inserted = await tx
            .insert(contractEvents)
            .values({
              propertyId,
              contractId,
              eventId: event.id,
              ledger: event.ledger,
              type: decoded.name,
              payload: {
                txHash: event.txHash,
                from: decoded.from ?? null,
                to: decoded.to ?? null,
                amount: decoded.amount?.toString() ?? null,
              },
            })
            .onConflictDoNothing({ target: contractEvents.eventId })
            .returning({ id: contractEvents.id });
          // Only a newly stored event moves balances; a replayed one is skipped.
          if (inserted.length > 0) {
            for (const change of balanceChanges(decoded)) {
              await holders.adjust(propertyId, change.holder, change.delta);
            }
          }
          lastLedger = Math.max(lastLedger, event.ledger);
        }
        const position = { lastLedger, lastPagingToken: nextToken ?? null, updatedAt: new Date() };
        await tx
          .insert(indexerCursors)
          .values({ contractId, ...position })
          .onConflictDoUpdate({ target: indexerCursors.contractId, set: position });
      });

      if (page.events.length < PAGE_LIMIT || !nextToken) return;
      pagingToken = nextToken;
    }
  }
}
