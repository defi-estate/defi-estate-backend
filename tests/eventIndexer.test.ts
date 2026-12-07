import { describe, expect, it } from 'bun:test';
import { Keypair, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { balanceChanges, decodeTokenEvent } from '../src/workers/eventIndexer';

const alice = Keypair.random().publicKey();
const bob = Keypair.random().publicKey();

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const addr = (a: string) => nativeToScVal(a, { type: 'address' });
const amountMap = (n: bigint) =>
  nativeToScVal({ amount: n }, { type: { amount: ['symbol', 'i128'] } });

describe('decodeTokenEvent', () => {
  it('decodes a mint', () => {
    const event = decodeTokenEvent({ topic: [sym('mint'), addr(alice)], value: amountMap(500n) });
    expect(event).toEqual({ name: 'mint', to: alice, amount: 500n });
    expect(balanceChanges(event)).toEqual([{ holder: alice, delta: 500n }]);
  });

  it('decodes a transfer into a debit and a credit', () => {
    const event = decodeTokenEvent({
      topic: [sym('transfer'), addr(alice), addr(bob)],
      value: amountMap(40n),
    });
    expect(balanceChanges(event)).toEqual([
      { holder: alice, delta: -40n },
      { holder: bob, delta: 40n },
    ]);
  });

  it('decodes a burn', () => {
    const event = decodeTokenEvent({ topic: [sym('burn'), addr(bob)], value: amountMap(3n) });
    expect(balanceChanges(event)).toEqual([{ holder: bob, delta: -3n }]);
  });

  it('accepts a bare i128 value', () => {
    const event = decodeTokenEvent({
      topic: [sym('mint'), addr(alice)],
      value: nativeToScVal(9n, { type: 'i128' }),
    });
    expect(event.amount).toBe(9n);
  });

  it('ignores events that do not move balances', () => {
    const event = decodeTokenEvent({
      topic: [sym('whitelist_updated'), addr(alice)],
      value: nativeToScVal(true),
    });
    expect(event.name).toBe('whitelist_updated');
    expect(balanceChanges(event)).toEqual([]);
  });
});
