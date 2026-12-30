import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { describe, expect, it } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { fixedNetworkIdOf, spendOf } from './spent-outpoints';

const KEY = new Uint8Array(32).fill(1);
const PAYMENT = btc.p2tr(btc.utils.pubSchnorr(KEY));

describe(spendOf.name, () => {
  it('names the id, without the witnesses, and every coin', () => {
    const tx = new btc.Transaction();
    for (const [txid, index] of [
      ['a1'.repeat(31) + '02', 3],
      ['a2'.repeat(32), 0],
    ] as const) {
      const witnessUtxo = { script: PAYMENT.script, amount: 10_000n };
      tx.addInput({ txid, index, witnessUtxo, tapInternalKey: PAYMENT.tapInternalKey });
    }
    tx.addOutput({ script: PAYMENT.script, amount: 19_000n });
    tx.sign(KEY);
    tx.finalize();
    expect(spendOf(tx.hex)).toEqual({
      txid: tx.id,
      outpoints: [`${'a1'.repeat(31)}02:3`, `${'a2'.repeat(32)}:0`],
    });
  });

  it('throws on bytes that are no transaction', () => {
    expect(() => spendOf('00')).toThrow();
    expect(() => spendOf(`${hex.encode(KEY)}zz`)).toThrow();
  });
});

describe(fixedNetworkIdOf.name, () => {
  it.each(Object.entries(defaultNetworksKeyedById))('keeps the built-in %s', (id, network) => {
    expect(fixedNetworkIdOf(network)).toBe(id);
  });

  it.each(['mainnet', 'testnet', 'testnet4', 'signet', 'regtest'] as const)(
    'counts an added network as the built-in one with the same coins: %s',
    id => {
      const added = { ...defaultNetworksKeyedById[id], id: 'my-own' };
      expect(fixedNetworkIdOf(added)).toBe(id);
    }
  );
});
