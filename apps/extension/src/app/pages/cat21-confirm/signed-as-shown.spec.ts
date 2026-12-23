import * as btc from '@scure/btc-signer';
import { describe, expect, it } from 'vitest';

import { humanizeCat21Error } from '@app/features/cat21-confirmation/cat21-error-copy';

import type { DeclaredCat21Intent } from './declared-cat21-intent';
import { assertAskAsShown, assertSignedAsShown } from './signed-as-shown';

/* What is signed is what the confirm window shows: one correct transaction per
   action, then the same one with a single part changed. */

const PAYMENT = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
const ORDINALS = 'bc1putuzj9lyfcm8fef9jpy85nmh33cxuq9u6wyuk536t9kemdk37yjqmkc0pg';
const RECIPIENT = 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0';
const SELLER = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const ELSEWHERE = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

const CAT_ID = 'ab'.repeat(32);
const catCoin = { txid: 'cd'.repeat(32), vout: 1 };
const otherCoin = { txid: 'ef'.repeat(32), vout: 1 };
const CAT_SATS = 3_000;

interface Coin {
  txid: string;
  vout: number;
}
type Output = [address: string, sats: number];

function psbt(coin: Coin, outputs: Output[]): Uint8Array {
  const tx = new btc.Transaction({ lockTime: 21 });
  tx.addInput({
    txid: coin.txid,
    index: coin.vout,
    witnessUtxo: {
      script: btc.OutScript.encode(btc.Address().decode(ORDINALS)),
      amount: BigInt(CAT_SATS),
    },
  });
  for (const [address, sats] of outputs) tx.addOutputAddress(address, BigInt(sats));
  return tx.toPSBT();
}

const context = {
  networkLabel: 'mainnet',
  paymentAddress: PAYMENT,
  ordinalsAddress: ORDINALS,
  resolveCatUtxo(catId: string) {
    if (catId !== CAT_ID) throw new Error('another cat');
    return catCoin;
  },
} as const;

const expected = { expectedCatIds: [CAT_ID], expectedInscriptionIds: [] };
const mint: DeclaredCat21Intent = {
  kind: 'mint',
  intent: { recipient: RECIPIENT, feeRate: 5, tip: { address: SELLER, value: 1_000 } },
};
const transfer: DeclaredCat21Intent = {
  kind: 'transfer',
  intent: { catId: CAT_ID, recipient: RECIPIENT, feeRate: 5 },
};
const bid: DeclaredCat21Intent = {
  kind: 'place_bid',
  intent: {
    catId: CAT_ID,
    catNumber: 42,
    bidSats: 21_000,
    sellerPaymentAddress: SELLER,
    feeRate: 5,
    ...expected,
  },
};
const accept: DeclaredCat21Intent = {
  kind: 'accept_bid',
  intent: {
    bidPsbt: '',
    expectedCatId: CAT_ID,
    expectedPriceSats: 21_000,
    expectedSellerUtxo: catCoin,
    ...expected,
  },
};
const ask = { catId: CAT_ID, priceSats: 21_000, paymentAddress: PAYMENT };
const createAsk: DeclaredCat21Intent = { kind: 'create_ask', intent: { ...ask, ...expected } };

const paid = 21_000 + CAT_SATS;

describe('a signature is for what the window shows', () => {
  it.each<[string, DeclaredCat21Intent, Coin, Output[]]>([
    [
      'a mint with its tip',
      mint,
      otherCoin,
      [
        [RECIPIENT, 546],
        [SELLER, 1_000],
        [PAYMENT, 900],
      ],
    ],
    ['a cat to its recipient', transfer, catCoin, [[RECIPIENT, CAT_SATS]]],
    [
      'a bid at its price',
      bid,
      catCoin,
      [
        [ORDINALS, CAT_SATS],
        [SELLER, paid],
      ],
    ],
    [
      'a sale at its price',
      accept,
      catCoin,
      [
        [ELSEWHERE, CAT_SATS],
        [PAYMENT, paid],
      ],
    ],
    [
      'a sale above its price',
      accept,
      catCoin,
      [
        [ELSEWHERE, CAT_SATS],
        [PAYMENT, paid + 1],
      ],
    ],
  ])('%s goes on', (_name, shown, coin, outputs) => {
    expect(assertSignedAsShown(psbt(coin, outputs), shown, context)).toBeUndefined();
  });

  it.each<[string, DeclaredCat21Intent | null, Coin, Output[]]>([
    [
      'recipient',
      mint,
      otherCoin,
      [
        [ELSEWHERE, 546],
        [SELLER, 1_000],
      ],
    ],
    [
      'tip',
      mint,
      otherCoin,
      [
        [RECIPIENT, 546],
        [SELLER, 1_001],
      ],
    ],
    [
      'tip',
      mint,
      otherCoin,
      [
        [RECIPIENT, 546],
        [ELSEWHERE, 1_000],
      ],
    ],
    ['recipient', transfer, catCoin, [[ELSEWHERE, CAT_SATS]]],
    ['cat', transfer, otherCoin, [[RECIPIENT, CAT_SATS]]],
    [
      'cat',
      bid,
      otherCoin,
      [
        [ORDINALS, CAT_SATS],
        [SELLER, paid],
      ],
    ],
    [
      'recipient',
      bid,
      catCoin,
      [
        [ELSEWHERE, CAT_SATS],
        [SELLER, paid],
      ],
    ],
    [
      'seller',
      bid,
      catCoin,
      [
        [ORDINALS, CAT_SATS],
        [ELSEWHERE, paid],
      ],
    ],
    [
      'price',
      bid,
      catCoin,
      [
        [ORDINALS, CAT_SATS],
        [SELLER, paid + 1],
      ],
    ],
    [
      'price',
      bid,
      catCoin,
      [
        [ORDINALS, CAT_SATS],
        [SELLER, paid - 1],
      ],
    ],
    [
      'cat',
      accept,
      otherCoin,
      [
        [ELSEWHERE, CAT_SATS],
        [PAYMENT, paid],
      ],
    ],
    [
      'seller',
      accept,
      catCoin,
      [
        [ELSEWHERE, CAT_SATS],
        [SELLER, paid],
      ],
    ],
    [
      'price',
      accept,
      catCoin,
      [
        [ELSEWHERE, CAT_SATS],
        [PAYMENT, paid - 1],
      ],
    ],
    ['no transaction is shown', createAsk, catCoin, [[RECIPIENT, CAT_SATS]]],
    ['no transaction is shown', null, catCoin, [[RECIPIENT, CAT_SATS]]],
  ])('another %s is refused (%#)', (part, shown, coin, outputs) => {
    expect(() => assertSignedAsShown(psbt(coin, outputs), shown, context)).toThrow(
      `signed-not-as-shown: ${part}`
    );
  });

  it('the refusal reads as one sentence', () => {
    expect(humanizeCat21Error('broadcast-failed', 'signed-not-as-shown: price')).toBe(
      'What would be signed is not what this window shows, so nothing was signed. Close it and start again.'
    );
  });
});

describe('an ask is published as the window shows it', () => {
  it('the same cat, price and payout go on', () => {
    expect(assertAskAsShown(ask, createAsk)).toBeUndefined();
  });

  it.each([
    ['cat', { ...ask, catId: 'ef'.repeat(32) }, createAsk],
    ['price', { ...ask, priceSats: 21_001 }, createAsk],
    ['seller', { ...ask, paymentAddress: ELSEWHERE }, createAsk],
    ['no ask is shown', ask, transfer],
  ])('another %s is refused', (part, published, shown) => {
    expect(() => assertAskAsShown(published, shown)).toThrow(`signed-not-as-shown: ${part}`);
  });
});
