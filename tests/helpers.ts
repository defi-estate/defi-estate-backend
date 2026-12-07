import { Keypair } from '@stellar/stellar-sdk';
import { createApp, type AppDeps } from '../src/app';
import { InMemoryPropertyRepository } from '../src/repositories/PropertyRepository';
import { InMemoryUserRepository } from '../src/repositories/UserRepository';
import { InMemoryKycRepository } from '../src/repositories/KycRepository';
import { InMemoryTransactionRepository } from '../src/repositories/TransactionRepository';
import { InMemoryHolderBalanceRepository } from '../src/repositories/HolderBalanceRepository';
import { InMemoryDistributionRepository } from '../src/repositories/DistributionRepository';
import { InMemoryIdempotencyStore } from '../src/middleware/idempotency';
import { AuthService } from '../src/services/AuthService';
import { InMemoryAuditService } from '../src/services/AuditService';
import { DistributionService } from '../src/services/DistributionService';
import { InMemoryNotificationQueue } from '../src/services/NotificationService';
import { InMemoryStorageService } from '../src/services/StorageService';
import type { ContractGateway } from '../src/services/StellarService';

export const JWT_SECRET = 'test-secret-that-is-at-least-32-characters';
export const TOKEN_CONTRACT = `C${'A'.repeat(55)}`;
export const DISTRIBUTOR_CONTRACT = `C${'B'.repeat(55)}`;

export const propertyPayload = {
  name: 'Lekki Garden Apartments',
  type: 'residential',
  location: { address: '12 Admiralty Way', city: 'Lagos', country: 'NG' },
  valuationUsdCents: 50_000_000,
  totalShares: 10_000,
  expectedYieldBps: 750,
};

export interface ContractCall {
  method: 'setWhitelisted' | 'mint' | 'distribute';
  args: unknown[];
}

/** Records calls instead of touching the network; set `failWith` to simulate an RPC failure. */
export class FakeContracts implements ContractGateway {
  readonly calls: ContractCall[] = [];
  failWith: Error | null = null;
  private counter = 0;

  private async record(method: ContractCall['method'], args: unknown[]) {
    this.calls.push({ method, args });
    if (this.failWith) throw this.failWith;
    this.counter += 1;
    return { txHash: `${method}-${this.counter}`, result: null };
  }

  setWhitelisted(contractId: string, account: string, allowed: boolean) {
    return this.record('setWhitelisted', [contractId, account, allowed]);
  }

  mint(contractId: string, to: string, amount: bigint) {
    return this.record('mint', [contractId, to, amount]);
  }

  distribute(contractId: string, allocations: Map<string, bigint>) {
    return this.record('distribute', [contractId, allocations]);
  }
}

export function buildTestApp(overrides: Partial<AppDeps> = {}) {
  const users = new InMemoryUserRepository();
  const auth = new AuthService({ users, jwtSecret: JWT_SECRET });
  const properties = new InMemoryPropertyRepository();
  const kyc = new InMemoryKycRepository();
  const audit = new InMemoryAuditService();
  const transactions = new InMemoryTransactionRepository();
  const holders = new InMemoryHolderBalanceRepository();
  const contracts = new FakeContracts();
  const storage = new InMemoryStorageService();
  const notifications = new InMemoryNotificationQueue();
  const distributionRepo = new InMemoryDistributionRepository();
  const distributions = new DistributionService({
    distributions: distributionRepo,
    balances: holders,
    contracts,
    distributorContractId: DISTRIBUTOR_CONTRACT,
    notifications,
  });

  const app = createApp({
    auth,
    properties,
    kyc,
    audit,
    transactions,
    holders,
    contracts,
    storage,
    distributions,
    notifications,
    corsOrigins: ['http://localhost:3000'],
    rateLimitPerMinute: 1000,
    idempotencyStore: new InMemoryIdempotencyStore(),
    logRequest: () => {},
    ...overrides,
  });

  /** Signs in a fresh wallet through the real challenge/verify flow and returns its token. */
  async function signIn(role: 'investor' | 'operator' = 'investor', keypair = Keypair.random()) {
    if (role === 'operator') await users.setRole(keypair.publicKey(), 'operator');
    const challenge = await call('POST', '/auth/challenge', { publicKey: keypair.publicKey() });
    const { nonce } = challenge.body.data as { nonce: string };
    const signature = keypair.sign(Buffer.from(nonce, 'utf8')).toString('base64');
    const verified = await call('POST', '/auth/verify', {
      publicKey: keypair.publicKey(),
      nonce,
      signature,
    });
    return { token: (verified.body.data as { token: string }).token, keypair };
  }

  async function call(
    method: string,
    path: string,
    body?: unknown,
    token?: string,
    headers: Record<string, string> = {},
  ) {
    const init: RequestInit = { method, headers: { ...headers } };
    const h = init.headers as Record<string, string>;
    if (token) h.authorization = `Bearer ${token}`;
    if (body !== undefined) {
      h['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await app.handle(new Request(`http://localhost${path}`, init));
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parsed: any = text ? JSON.parse(text) : null;
    return { status: res.status, headers: res.headers, body: parsed };
  }

  /** Creates a property and walks it to `tokenized`, returning its id. */
  async function tokenizedProperty(operatorToken: string): Promise<string> {
    const created = await call('POST', '/properties', propertyPayload, operatorToken);
    const id = created.body.data.id as string;
    await call('PATCH', `/properties/${id}`, { status: 'pending_review' }, operatorToken);
    await call(
      'PATCH',
      `/properties/${id}`,
      { status: 'tokenized', tokenContractId: TOKEN_CONTRACT },
      operatorToken,
    );
    return id;
  }

  return {
    app,
    call,
    signIn,
    tokenizedProperty,
    users,
    auth,
    properties,
    kyc,
    audit,
    transactions,
    holders,
    contracts,
    storage,
    notifications,
  };
}
