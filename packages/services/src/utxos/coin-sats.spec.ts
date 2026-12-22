import type { BitcoinTransaction, OwnedUtxo } from '@leather.io/models';

import { coinSats } from './coin-sats';
import { dustSatThreshold, getUtxoTotals } from './utxos.utils';

// What `wallet_status` tells an agent about the payment address's sats. The
// buckets come from the real `getUtxoTotals`, so a bucket shape it never
// produces cannot make these pass.

const HTTP_503 = 'cat21-ord answered HTTP 503';
const NOT_INDEXED = 'cat21-ord has not indexed this coin yet';

const PAYMENT = 'bc1q-payment';

function owned(fill: string, value: number, address = PAYMENT): OwnedUtxo {
  return {
    txid: fill.repeat(64),
    vout: 0,
    value,
    height: 840_000,
    address,
    path: "m/84'/0'/0'/0/0",
    keyOrigin: 'f/84/0/0/0/0',
  };
}
function idOf({ txid, vout }: { txid: string; vout: number }) {
  return { txid, vout };
}

const plain = owned('a', 30_000);
const cat = owned('c', 546);
const unread = owned('d', 50_000);
const unindexed = owned('e', 7_000);

describe(coinSats.name, () => {
  it('counts neither a cat coin nor an unchecked coin as spendable, and no coin twice', () => {
    const totals = getUtxoTotals('f', [plain, cat, unread, unindexed], [], {
      catBearing: [idOf(cat)],
      unchecked: [
        { id: idOf(unread), cause: HTTP_503 },
        { id: idOf(unindexed), cause: NOT_INDEXED },
      ],
    });
    // The bucket the numbers must not double: it holds all three held-back coins.
    expect(totals.protected).toEqual([cat, unread, unindexed]);
    expect(coinSats(totals, PAYMENT)).toEqual({
      spendableSats: 30_000,
      protectedSats: 546,
      uncheckedSats: 57_000,
      uncheckedCauses: [HTTP_503, NOT_INDEXED],
    });
  });

  it('counts only the coins at the asked address, whichever bucket they are in', () => {
    const elsewhere = ['1', '2', '3'].map(fill => owned(fill, 90_000, 'bc1q-change-7'));
    const [free, withCat, notRead] = elsewhere;
    const totals = getUtxoTotals('f', [plain, ...elsewhere], [], {
      catBearing: [idOf(withCat)],
      unchecked: [{ id: idOf(notRead), cause: HTTP_503 }],
    });
    expect(totals.available).toEqual([plain, free]);
    expect(coinSats(totals, PAYMENT)).toEqual({
      spendableSats: 30_000,
      protectedSats: 0,
      uncheckedSats: 0,
      uncheckedCauses: [],
    });
  });

  it('names each cause once', () => {
    const totals = getUtxoTotals('f', [unread, unindexed], [], {
      catBearing: [],
      unchecked: [unread, unindexed].map(c => ({ id: idOf(c), cause: HTTP_503 })),
    });
    expect(coinSats(totals, PAYMENT).uncheckedCauses).toEqual([HTTP_503]);
  });

  it('counts a held-back coin that is dust, or that a pending transaction spends, nowhere', () => {
    const dust = owned('b', dustSatThreshold - 1);
    const leaving = owned('9', 20_000);
    const pendingSpend: BitcoinTransaction = {
      txid: '8'.repeat(64),
      vin: [
        { txid: leaving.txid, n: 0, value: '20000', address: 'bc1qtest', owned: true, path: 'p' },
      ],
      vout: [],
    };
    const totals = getUtxoTotals('f', [plain, dust], [pendingSpend], {
      catBearing: [idOf(dust), idOf(leaving)],
      unchecked: [],
    });
    expect(totals.protected).toHaveLength(2);
    expect(coinSats(totals, PAYMENT)).toEqual({
      spendableSats: 30_000,
      protectedSats: 0,
      uncheckedSats: 0,
      uncheckedCauses: [],
    });
  });
});
