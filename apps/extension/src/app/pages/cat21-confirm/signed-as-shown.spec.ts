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
/** The coin of the payment address that pays beside the first one. */
const FUNDING_SATS = 100_000;
const FEE_SATS = 900;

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
  tx.addInput({
    txid: '12'.repeat(32),
    index: 0,
    witnessUtxo: {
      script: btc.OutScript.encode(btc.Address().decode(PAYMENT)),
      amount: BigInt(FUNDING_SATS),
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
    return { ...catCoin, value: CAT_SATS };
  },
  feeSats: null,
} as const;

/** The same window with a network fee on it. */
function showingFee(feeSats: number) {
  return { ...context, feeSats };
}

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
/** What comes back to the payment address when everything else and the fee are paid. */
function changeAfter(...sats: number[]) {
  return CAT_SATS + FUNDING_SATS - FEE_SATS - sats.reduce((sum, part) => sum + part, 0);
}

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
      'What would be signed is not what the confirm window shows, so nothing was signed or sent. Close the window and start again.'
    );
  });
});

/* Every output is one the window shows or comes back to the account's payment
   address, and the inputs less the outputs are the fee on it. */
describe('the transaction is compared with the window, output by output', () => {
  const untipped: DeclaredCat21Intent = {
    kind: 'mint',
    intent: { recipient: RECIPIENT, feeRate: 5 },
  };
  const tipToSelf: DeclaredCat21Intent = {
    kind: 'mint',
    intent: { recipient: RECIPIENT, feeRate: 5, tip: { address: PAYMENT, value: 1_000 } },
  };
  const toOwnPayment: DeclaredCat21Intent = {
    kind: 'transfer',
    intent: { catId: CAT_ID, recipient: PAYMENT, feeRate: 5 },
  };
  const minted: Output = [RECIPIENT, 546];
  const tipped: Output = [SELLER, 1_000];
  const moved: Output = [RECIPIENT, CAT_SATS];
  const received: Output = [ORDINALS, CAT_SATS];
  const bidPaid: Output = [SELLER, paid];

  const actions: [string, DeclaredCat21Intent, Coin, Output[]][] = [
    ['a mint', untipped, otherCoin, [minted]],
    ['a mint with a tip', mint, otherCoin, [minted, tipped]],
    ['a mint with a tip to the own address', tipToSelf, otherCoin, [minted, [PAYMENT, 1_000]]],
    ['a transfer', transfer, catCoin, [moved]],
    ['a transfer to the own payment address', toOwnPayment, catCoin, [[PAYMENT, CAT_SATS]]],
    ['a bid', bid, catCoin, [received, bidPaid]],
  ];
  function changeOf(outputs: Output[]) {
    return changeAfter(...outputs.map(([, sats]) => sats));
  }

  it.each(actions)('%s goes on with its change', (_name, shown, coin, outputs) => {
    const signed = psbt(coin, [...outputs, [PAYMENT, changeOf(outputs)]]);
    expect(assertSignedAsShown(signed, shown, showingFee(FEE_SATS))).toBeUndefined();
  });

  it.each(actions)('%s goes on without change', (_name, shown, coin, outputs) => {
    // The whole rest is the fee, and the window shows it as the fee.
    const fee = changeOf(outputs) + FEE_SATS;
    expect(assertSignedAsShown(psbt(coin, outputs), shown, showingFee(fee))).toBeUndefined();
  });

  it.each(actions)('%s goes on where the window shows no fee', (_name, shown, coin, outputs) => {
    const signed = psbt(coin, [...outputs, [PAYMENT, changeOf(outputs)]]);
    expect(assertSignedAsShown(signed, shown, context)).toBeUndefined();
  });

  it('the change is compared by its script, not by how the address is written', () => {
    const signed = psbt(catCoin, [moved, [PAYMENT, changeOf([moved])]]);
    const written = { ...showingFee(FEE_SATS), paymentAddress: PAYMENT.toUpperCase() };
    expect(assertSignedAsShown(signed, transfer, written)).toBeUndefined();
  });

  it.each(actions)('%s with one more output elsewhere is refused', (_n, shown, coin, outputs) => {
    const rest = changeOf(outputs) - 20_000;
    for (const more of [
      [[ELSEWHERE, 20_000] satisfies Output, [PAYMENT, rest] satisfies Output],
      [[PAYMENT, rest] satisfies Output, [ELSEWHERE, 20_000] satisfies Output],
    ]) {
      expect(() =>
        assertSignedAsShown(psbt(coin, [...outputs, ...more]), shown, showingFee(FEE_SATS))
      ).toThrow('signed-not-as-shown: change');
    }
  });

  it.each(actions)('%s with an output of no value is refused', (_n, shown, coin, outputs) => {
    const elsewhere = btc.OutScript.encode(btc.Address().decode(ELSEWHERE));
    // OP_RETURN and four bytes.
    const opReturn = new Uint8Array([0x6a, 0x04, 0x63, 0x61, 0x74, 0x73]);
    for (const script of [elsewhere, opReturn]) {
      const tx = btc.Transaction.fromPSBT(psbt(coin, [...outputs, [PAYMENT, changeOf(outputs)]]), {
        allowUnknownOutputs: true,
      });
      tx.addOutput({ script, amount: 0n });
      expect(() => assertSignedAsShown(tx.toPSBT(), shown, showingFee(FEE_SATS))).toThrow(
        'signed-not-as-shown: change'
      );
    }
  });

  it('a tip paid twice is refused', () => {
    const outputs = [minted, tipped, tipped];
    const signed = psbt(otherCoin, [...outputs, [PAYMENT, changeOf(outputs)]]);
    expect(() => assertSignedAsShown(signed, mint, showingFee(FEE_SATS))).toThrow(
      'signed-not-as-shown: change'
    );
  });

  it.each<[string, DeclaredCat21Intent, Coin, Output[]]>([
    ['a mint above its 546 sats', untipped, otherCoin, [[RECIPIENT, 547]]],
    ['a transfer below the value of the coin', transfer, catCoin, [[RECIPIENT, 546]]],
    ['a transfer above it', transfer, catCoin, [[RECIPIENT, CAT_SATS + 1]]],
    ['a bid below the value of the coin', bid, catCoin, [[ORDINALS, 546], bidPaid]],
  ])('%s is refused', (_name, shown, coin, outputs) => {
    const signed = psbt(coin, [...outputs, [PAYMENT, changeOf(outputs)]]);
    expect(() => assertSignedAsShown(signed, shown, showingFee(FEE_SATS))).toThrow(
      'signed-not-as-shown: value'
    );
  });

  it.each(actions)('%s at another fee is refused', (_name, shown, coin, outputs) => {
    for (const aside of [1, -1]) {
      const signed = psbt(coin, [...outputs, [PAYMENT, changeOf(outputs) + aside]]);
      expect(() => assertSignedAsShown(signed, shown, showingFee(FEE_SATS))).toThrow(
        'signed-not-as-shown: fee'
      );
    }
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
