import type { BitcoinTx } from '@leather.io/models';

import { getBitcoinTxValue } from './utils';

const script = { scriptpubkey: '', scriptpubkey_asm: '', scriptpubkey_type: 'v0_p2wpkh' };

/** A transaction that spends `spent` sats of the account and pays it `paid`, with others in it. */
function transaction(spent: number[], paid: number[]): BitcoinTx {
  const vin = [['bc1qother', 7_000] as const, ...spent.map(value => ['bc1qown', value] as const)];
  const vout = [['bc1qother', 5_000] as const, ...paid.map(value => ['bc1qown', value] as const)];
  return {
    txid: 'ab'.repeat(32),
    version: 2,
    locktime: 0,
    vin: vin.map(([scriptpubkey_address, value], index) => ({
      txid: 'cd'.repeat(32),
      vout: index,
      prevout: { ...script, scriptpubkey_address, value },
      scriptsig: '',
      scriptsig_asm: '',
      witness: [],
      is_coinbase: false,
      sequence: 0,
    })),
    vout: vout.map(([scriptpubkey_address, value]) => ({ ...script, scriptpubkey_address, value })),
    size: 200,
    weight: 561,
    fee: 0,
    status: { confirmed: true, block_height: 0, block_hash: '', block_time: 0 },
  };
}

function valueOf(spent: number[], paid: number[]) {
  const value = getBitcoinTxValue(address => address === 'bc1qown', transaction(spent, paid));
  return value.replaceAll('\u00a0', ' ');
}

describe('the amount of a transaction in the history on Home', () => {
  it.each([
    ['received', [], [40_000], '40 000 sats'],
    ['received on two outputs', [], [50, 49], '99 sats'],
    ['received, from 0.01 BTC', [], [600_000, 400_000], '0.01000000 BTC'],
    ['sent, less the change', [300_000, 200_000], [99_000], '-401 000 sats'],
    ['sent, up to 0.01 BTC', [999_999], [], '-999 999 sats'],
    ['sent, from 0.01 BTC', [5_000_000], [1_000_000], '-0.04000000 BTC'],
    ['sent to the account itself', [40_000], [40_000], '0 sats'],
  ])('%s', (_, spent, paid, text) => {
    expect(valueOf(spent, paid)).toBe(text);
  });

  it('is empty without a transaction', () => {
    expect(getBitcoinTxValue(() => true)).toBe('');
  });
});
