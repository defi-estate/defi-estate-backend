import {
  Address,
  Contract,
  Keypair,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { HttpError } from '../lib/errors';

export interface StellarServiceConfig {
  rpcUrl: string;
  networkPassphrase: string;
  adminSecret: string;
  /** Confirmation polling; defaults suit testnet/mainnet ledger close times. */
  pollIntervalMs?: number;
  maxPollAttempts?: number;
}

/** Subset of `rpc.Server` this service uses, so tests can stub the network. */
export interface SorobanRpcClient {
  getAccount(accountId: string): Promise<ConstructorParameters<typeof TransactionBuilder>[0]>;
  simulateTransaction(tx: Transaction): Promise<rpc.Api.SimulateTransactionResponse>;
  sendTransaction(tx: Transaction): Promise<rpc.Api.SendTransactionResponse>;
  getTransaction(hash: string): Promise<rpc.Api.GetTransactionResponse>;
}

export interface InvocationResult {
  txHash: string;
  result: unknown;
}

/** The admin-signed contract calls the API makes. Routes depend on this, not on the class. */
export interface ContractGateway {
  setWhitelisted(
    tokenContractId: string,
    account: string,
    allowed: boolean,
  ): Promise<InvocationResult>;
  mint(tokenContractId: string, to: string, amount: bigint): Promise<InvocationResult>;
  distribute(
    distributorContractId: string,
    allocations: Map<string, bigint>,
  ): Promise<InvocationResult>;
}

const TX_TIMEOUT_SECONDS = 30;

export class StellarService implements ContractGateway {
  private readonly rpc: SorobanRpcClient;
  private readonly admin: Keypair;
  private readonly networkPassphrase: string;
  private readonly pollIntervalMs: number;
  private readonly maxPollAttempts: number;

  constructor(config: StellarServiceConfig, rpcClient?: SorobanRpcClient) {
    try {
      this.admin = Keypair.fromSecret(config.adminSecret);
    } catch {
      // Never echo the secret, even partially.
      throw new Error('STELLAR_ADMIN_SECRET is not a valid Stellar secret key');
    }
    this.networkPassphrase = config.networkPassphrase;
    this.pollIntervalMs = config.pollIntervalMs ?? 1000;
    this.maxPollAttempts = config.maxPollAttempts ?? 30;
    this.rpc =
      rpcClient ??
      new rpc.Server(config.rpcUrl, { allowHttp: config.rpcUrl.startsWith('http://') });
  }

  get adminPublicKey(): string {
    return this.admin.publicKey();
  }

  setWhitelisted(tokenContractId: string, account: string, allowed: boolean) {
    return this.invoke(tokenContractId, 'set_whitelisted', [
      new Address(account).toScVal(),
      nativeToScVal(allowed, { type: 'bool' }),
    ]);
  }

  mint(tokenContractId: string, to: string, amount: bigint) {
    if (amount <= 0n) {
      throw new HttpError(400, 'INVALID_AMOUNT', 'Mint amount must be greater than zero');
    }
    return this.invoke(tokenContractId, 'mint', [
      new Address(to).toScVal(),
      nativeToScVal(amount, { type: 'i128' }),
    ]);
  }

  /** Calls `distribute(allocations: Map<Address, i128>)` on the yield distributor. */
  distribute(distributorContractId: string, allocations: Map<string, bigint>) {
    const entries = [...allocations].map(
      ([holder, amount]) =>
        new xdr.ScMapEntry({
          key: new Address(holder).toScVal(),
          val: nativeToScVal(amount, { type: 'i128' }),
        }),
    );
    // Soroban requires map keys in ascending order.
    entries.sort((a, b) => Buffer.compare(a.key().toXDR(), b.key().toXDR()));
    return this.invoke(distributorContractId, 'distribute', [xdr.ScVal.scvMap(entries)]);
  }

  private async invoke(contractId: string, method: string, args: xdr.ScVal[]) {
    const source = await this.rpc.getAccount(this.admin.publicKey());
    const tx = new TransactionBuilder(source, {
      fee: '100',
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(TX_TIMEOUT_SECONDS)
      .build();

    const simulation = await this.rpc.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(simulation)) {
      throw new HttpError(502, 'SOROBAN_SIMULATION_FAILED', `Simulation of ${method} failed`, {
        error: simulation.error,
      });
    }
    const prepared = rpc.assembleTransaction(tx, simulation).build();
    prepared.sign(this.admin);

    const sent = await this.rpc.sendTransaction(prepared);
    if (sent.status === 'ERROR') {
      throw new HttpError(502, 'SOROBAN_SUBMISSION_FAILED', `Submission of ${method} failed`, {
        txHash: sent.hash,
      });
    }

    const final = await this.awaitConfirmation(sent.hash);
    return { txHash: sent.hash, result: decodeReturnValue(final.returnValue) };
  }

  private async awaitConfirmation(hash: string) {
    for (let attempt = 0; attempt < this.maxPollAttempts; attempt += 1) {
      const response = await this.rpc.getTransaction(hash);
      if (response.status === rpc.Api.GetTransactionStatus.SUCCESS) return response;
      if (response.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new HttpError(502, 'SOROBAN_TRANSACTION_FAILED', `Transaction ${hash} failed`, {
          txHash: hash,
        });
      }
      await Bun.sleep(this.pollIntervalMs);
    }
    throw new HttpError(504, 'SOROBAN_TRANSACTION_TIMEOUT', `Timed out waiting for ${hash}`, {
      txHash: hash,
    });
  }
}

function decodeReturnValue(value: xdr.ScVal | undefined): unknown {
  if (!value) return null;
  try {
    const native = scValToNative(value);
    return typeof native === 'bigint' ? native.toString() : native;
  } catch {
    return value.toXDR('base64');
  }
}
