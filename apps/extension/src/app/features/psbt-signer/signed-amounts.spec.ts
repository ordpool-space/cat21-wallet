import * as btc from '@scure/btc-signer';
import { largeScriptCoin, oversizedInputs } from '@tests/unit/oversized-inputs';
import { carriesOwnSignature } from '@tests/unit/own-signature';
import {
  foreignKey,
  psbtOf,
  secondAccountKeys,
  segwitKey,
  segwitPayment,
  taprootKey,
  taprootPayment,
} from '@tests/unit/psbt-signing-wallet';
import { addressOnMainnet, parentWith, shownRequest } from '@tests/unit/shown-request';
import type { UtxoAssetDetail } from 'ordpool-sdk/core';

import { getPsbtTxInputs } from '@leather.io/bitcoin';

import { assetDetails } from '@app/features/plain-send-coins/plain-send-coins.fixtures';
import type { SignedInputContent } from '@app/features/plain-send-coins/plain-send-coins.types';

import { signingPlanCopy, signingRequestOf } from './psbt-signing-plan';
import type { ShownRequest } from './psbt-signing.types';
import { whoseCoins } from './signed-amounts';
import { assertSignedAsShown, signedAsShownCopy } from './signed-as-shown';
import { assetsCarried } from './what-can-change';

type Input = Parameters<btc.Transaction['addInput']>[0];
const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
const nothing = { assets: [], isComplete: true };
const { ALL, ALL_ANYONECANPAY, DEFAULT, SINGLE, SINGLE_ANYONECANPAY } = btc.SigHash;
const types = [undefined, DEFAULT, ALL, ALL_ANYONECANPAY, SINGLE, SINGLE_ANYONECANPAY];
const allowed = types.map(type => type ?? DEFAULT);

const payment = segwitPayment().script;
const ordinals = taprootPayment().script;
const foreign = btc.p2wpkh(foreignKey.publicKey).script;
const nested = btc.p2sh(btc.p2wpkh(segwitKey.publicKey));
const asTaproot = btc.p2tr(segwitKey.publicKey.slice(1));
const policy = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, segwitKey.publicKey]));
const secondPolicy = btc.p2wsh(
  btc.p2ms(1, [foreignKey.publicKey, secondAccountKeys.segwit.publicKey])
);
const secondPayment = btc.p2wpkh(secondAccountKeys.segwit.publicKey).script;

function addressOf(script: Uint8Array): string {
  const address = addressOnMainnet(script);
  if (!address) throw new Error('The spec uses a script without an address');
  return address;
}

/** What a coin adds to its input besides the output it spends. */
interface Coin {
  whose: 'our-key' | 'own-rules' | 'second-account' | 'second-own-rules' | 'foreign';
  script: Uint8Array;
  extra?: Input;
}
const coins: Coin[] = [
  { whose: 'our-key', script: payment },
  { whose: 'our-key', script: ordinals, extra: { tapInternalKey: taprootKey.publicKey.slice(1) } },
  { whose: 'our-key', script: nested.script, extra: { redeemScript: nested.redeemScript } },
  {
    whose: 'our-key',
    script: asTaproot.script,
    extra: { tapInternalKey: asTaproot.tapInternalKey },
  },
  { whose: 'own-rules', script: policy.script, extra: { witnessScript: policy.witnessScript } },
  { whose: 'second-account', script: secondPayment },
  {
    whose: 'second-own-rules',
    script: secondPolicy.script,
    extra: { witnessScript: secondPolicy.witnessScript },
  },
  { whose: 'foreign', script: foreign },
];
function isOurs({ whose }: Coin) {
  return whose === 'our-key' || whose === 'second-account';
}
const wallet = {
  own: new Set(coins.filter(isOurs).map(({ script }) => addressOf(script))),
  keys: [keys.segwit, keys.taproot, secondAccountKeys.segwit.publicKey],
  home: [addressOf(payment), addressOf(ordinals)],
};

/** What the check works with, for a network that has these coins. */
function oursWith(network: ReturnType<typeof parentWith>['coins']) {
  return { coins: network, wallet, addressOf: addressOnMainnet };
}

interface Spent {
  coin: Coin;
  amount: bigint;
  type: number | undefined;
}
type ContentOf = Parameters<typeof shownRequest>[0]['contentOf'];
interface Paid {
  script: Uint8Array;
  amount: bigint;
}
function requestOf(
  spent: Spent[],
  paid: Paid[],
  signAtIndex?: number[],
  contentOf?: ContentOf,
  isFeeKnown?: boolean
) {
  const { txid, coins: network } = parentWith(
    spent.map(({ coin, amount }) => ({ script: coin.script, amount }))
  );
  const tx = psbtOf(
    spent.map(({ coin, amount, type }, index) => ({
      txid,
      index,
      witnessUtxo: { script: coin.script, amount },
      sighashType: type,
      ...coin.extra,
    })),
    paid
  );
  const request = signingRequestOf(signAtIndex);
  return {
    tx,
    txid,
    network,
    ...shownRequest({ tx, keys, wallet, request, allowed, contentOf, isFeeKnown }),
  };
}
function row(script: Uint8Array, amount: bigint) {
  return { address: addressOf(script), amount };
}
function spend(script: Uint8Array, amount: bigint, type?: number): Spent {
  const coin = coins.find(candidate => candidate.script === script);
  if (!coin) throw new Error('The spec has no such coin');
  return { coin, amount, type };
}
/** The request with every signature the plan asks for. */
function sign({ tx, plan }: Pick<ReturnType<typeof requestOf>, 'tx' | 'plan'>) {
  const signed = btc.Transaction.fromPSBT(tx.toPSBT());
  for (const { position, key } of plan.targets) {
    signed.signIdx((key === 'segwit' ? segwitKey : taprootKey).privateKey, position, allowed);
  }
  return signed;
}
function sumOf(amounts: bigint[]) {
  return amounts.reduce((sum, amount) => sum + amount, 0n);
}

describe('the amounts of the inputs the wallet signs', () => {
  it('stand per address, net of what comes back', () => {
    const { shown } = requestOf(
      [spend(payment, 1_000n), spend(nested.script, 50n)],
      [
        { script: payment, amount: 700n },
        { script: ordinals, amount: 90n },
      ]
    );
    expect(shown.amounts).toEqual({
      groups: [
        {
          positions: [0, 1],
          spentWith: [],
          amounts: [row(payment, 300n), row(nested.script, 50n), row(ordinals, -90n)],
          protectedOutput: null,
        },
      ],
      ownRules: [],
      unsigned: [],
      sent: 260n,
    });
  });

  it('are one amount when every signature fixes every output', () => {
    const { shown } = requestOf(
      [spend(payment, 500n, ALL_ANYONECANPAY), spend(ordinals, 600n, ALL)],
      [{ script: payment, amount: 900n }]
    );
    expect(shown.amounts.groups.map(({ amounts }) => amounts)).toEqual([
      [row(payment, -400n), row(ordinals, 600n)],
    ]);
  });

  it('stand for each signature by itself', () => {
    const paid = [
      { script: foreign, amount: 100n },
      { script: payment, amount: 900n },
    ];
    const { shown } = requestOf([spend(ordinals, 700n, SINGLE), spend(payment, 400n, ALL)], paid);
    expect(shown.amounts.groups).toEqual([
      {
        positions: [1],
        spentWith: [0],
        amounts: [row(ordinals, 700n), row(payment, -500n)],
        protectedOutput: null,
      },
      {
        positions: [0],
        spentWith: [1],
        amounts: [row(ordinals, 700n), row(payment, 400n)],
        protectedOutput: row(foreign, 100n),
      },
    ]);
  });

  it('count the own coin alone where the signature fixes no other input', () => {
    const paid = [
      { script: payment, amount: 300n },
      { script: payment, amount: 200n },
    ];
    const spent = [spend(ordinals, 600n), spend(nested.script, 500n)];
    const { shown } = requestOf(
      spent.map(coin => ({ ...coin, type: SINGLE_ANYONECANPAY })),
      paid
    );
    expect(shown.amounts.groups).toEqual([
      {
        positions: [0],
        spentWith: [],
        amounts: [row(ordinals, 600n), row(payment, -300n)],
        protectedOutput: row(payment, 300n),
      },
      {
        positions: [1],
        spentWith: [],
        amounts: [row(nested.script, 500n), row(payment, -200n)],
        protectedOutput: row(payment, 200n),
      },
    ]);
  });
});

describe('an own coin the request does not sign', () => {
  const paid = [{ script: payment, amount: 900n }];

  it.each([ALL, ALL_ANYONECANPAY, SINGLE])('is counted as given with type %i', type => {
    for (const script of [ordinals, nested.script, secondPayment]) {
      const { shown, txid } = requestOf([spend(payment, 100n, type), spend(script, 1_000n)], paid, [
        0,
      ]);
      expect(shown.amounts.groups).toMatchObject([
        {
          positions: [0],
          spentWith: [1],
          amounts: [row(payment, -800n), row(script, 1_000n)],
        },
      ]);
      expect(shown.amounts.unsigned).toEqual([
        {
          position: 1,
          outpoint: `${txid}:1`,
          ...row(script, 1_000n),
          spentBy: 'our-key',
          signedFor: null,
          carries: nothing,
        },
      ]);
      expect(shown.amounts.sent).toBe(200n);
    }
  });

  it('stands on a card of its own when no signature is used with it', () => {
    const spent = [spend(payment, 100n, SINGLE_ANYONECANPAY), spend(secondPayment, 1_000n)];
    expect(requestOf(spent, paid).shown.amounts.groups).toMatchObject([
      { positions: [], spentWith: [1], amounts: [row(secondPayment, 1_000n)] },
      { positions: [0], spentWith: [], amounts: [row(payment, -800n)] },
    ]);
  });

  it('is one that is final or carries a signature, whose type then counts for nothing', () => {
    const spent = [spend(payment, 100n, SINGLE_ANYONECANPAY), spend(payment, 1_000n, ALL)];
    const { tx } = requestOf(spent, paid);
    tx.signIdx(segwitKey.privateKey, 1);
    for (const isFinal of [false, true]) {
      if (isFinal) tx.finalizeIdx(1);
      const { plan, shown } = shownRequest({ tx, keys, wallet, allowed });
      expect(plan.targets.map(({ position }) => position)).toEqual([0]);
      expect(shown.amounts.unsigned).toMatchObject([{ position: 1, signedFor: 'every' }]);
      expect(shown.amounts.groups).toMatchObject([
        { positions: [], spentWith: [1], amounts: [row(payment, 1_000n)] },
        { positions: [0], amounts: [row(payment, -800n)] },
      ]);
    }
  });

  it('is not handed out when its older signature fixes other outputs than shown', () => {
    for (const [signedFor, type] of [
      ['every', ALL],
      ['every-output', ALL_ANYONECANPAY],
      ['one', SINGLE],
      ['none', btc.SigHash.NONE],
      [null, ALL],
    ] as const) {
      const spent = [spend(payment, 100n, ALL), spend(payment, 1_000n, type)];
      const { network, tx } = requestOf(spent, [...paid, ...paid]);
      if (signedFor) tx.signIdx(segwitKey.privateKey, 1, [type]);
      const request = signingRequestOf([0]);
      const { plan, shown } = shownRequest({ tx, keys, wallet, request, allowed });
      expect(shown.amounts.unsigned).toMatchObject([{ position: 1, signedFor }]);
      const signed = sign({ tx, plan });
      for (const other of ['every', 'every-output', 'one', 'none', 'unknown', null] as const) {
        const unsigned = shown.amounts.unsigned.map(coin => ({ ...coin, signedFor: other }));
        const seen = { ...shown, amounts: { ...shown.amounts, unsigned } };
        const checked = expect(() => assertSignedAsShown(tx, signed, seen, oursWith(network)));
        if (other === signedFor) checked.not.toThrow();
        else checked.toThrow(signedAsShownCopy.differs);
      }
    }
  });

  it('is named with its amount when it has rules of its own', () => {
    for (const { script } of [policy, secondPolicy]) {
      const spent = [spend(payment, 100n), spend(script, 700n)];
      const { shown, txid } = requestOf(spent, paid, [0]);
      expect(shown.amounts.unsigned).toEqual([
        {
          position: 1,
          outpoint: `${txid}:1`,
          ...row(script, 700n),
          spentBy: 'own-rules',
          signedFor: null,
          carries: nothing,
        },
      ]);
    }
  });

  it('refuses a request that gives a coin a leaf it does not have', () => {
    const tapLeafScript = btc.p2tr(
      segwitKey.publicKey.slice(1),
      btc.p2tr_pk(segwitKey.publicKey.slice(1)),
      undefined,
      true
    ).tapLeafScript;
    const other = btc.p2tr(foreignKey.publicKey.slice(1)).script;
    const txid = 'ab'.repeat(32);
    const tx = psbtOf([
      { txid, index: 0, witnessUtxo: { script: payment, amount: 100n } },
      { txid, index: 1, witnessUtxo: { script: other, amount: 100n }, tapLeafScript },
    ]);
    const { plan } = shownRequest({ tx, keys, wallet, request: signingRequestOf([0]) });
    expect(plan.refusal).toBe(signingPlanCopy.formUnknown(1));
  });
});

const inscription: UtxoAssetDetail = {
  ...assetDetails.inscription,
  inscriptionIds: [`${'1'.repeat(64)}i0`],
};
const contentsToFind: SignedInputContent[] = [
  { state: 'plain' },
  { state: 'assets', assets: inscription },
  { state: 'assets', assets: { ...inscription, incomplete: true } },
  { state: 'unknown', reason: 'HTTP 503' },
];

describe('a very high fee', () => {
  function present(satsPerVbyte: number) {
    return { satsPerVbyte, isPresent: true };
  }
  /** The box of the dialog, which the check compares by its amount and its tick. */
  function boxOf(fee: bigint) {
    return { fee, isNamed: false, comparison: 50, token: 'high' };
  }
  const paid = [{ script: payment, amount: 1_000n }];
  function check(seen: Partial<ShownRequest>, { fee = 50_000n, isKnown = true } = {}) {
    const spent = [spend(ordinals, 1_000n + fee, DEFAULT)];
    const { network, shown, ...request } = requestOf(spent, paid, [0], undefined, isKnown);
    const ticked = [...shown.ticked, ...(seen.ticked ?? [])];
    return expect(() =>
      assertSignedAsShown(
        request.tx,
        sign(request),
        { ...shown, fastestRate: present(1), ...seen, ticked },
        oursWith(isKnown ? network : new Map())
      )
    );
  }

  it.each([true, false])('needs its box and the tick, with its coins known: %s', isKnown => {
    const highFee = boxOf(50_000n);
    check({ highFee, ticked: ['high'] }, { isKnown }).not.toThrow();
    check({ highFee }, { isKnown }).toThrow(signedAsShownCopy.differs);
    check({}, { isKnown }).toThrow(signedAsShownCopy.differs);
    check({ highFee: { ...highFee, fee: 49_999n }, ticked: ['high'] }, { isKnown }).toThrow(
      signedAsShownCopy.differs
    );
  });

  it('needs none when it is not very high', () => {
    check({}, { fee: 900n }).not.toThrow();
    check({ fastestRate: present(100) }).not.toThrow();
  });

  it('needs its box above 200 sat/vB without any rate', () => {
    // One taproot coin and one P2WPKH output.
    const paid = [
      { script: payment, amount: 500n },
      { script: payment, amount: 500n },
    ];
    const size = 130n;
    for (const [fee, isAbove] of [
      [200n * size, false],
      [200n * size + 1n, true],
    ] as const) {
      const spent = [spend(ordinals, 1_000n + fee, DEFAULT)];
      const { network, shown, ...request } = requestOf(spent, paid, [0]);
      const result = expect(() =>
        assertSignedAsShown(request.tx, sign(request), shown, oursWith(network))
      );
      if (isAbove) result.toThrow(signedAsShownCopy.differs);
      else result.not.toThrow();
    }
  });

  it('needs its box above the lower limit when the rate is the last known one', () => {
    function last(satsPerVbyte: number) {
      return { satsPerVbyte, isPresent: false };
    }
    check({ fastestRate: last(1) }).toThrow(signedAsShownCopy.differs);
    check({ fastestRate: last(200) }).not.toThrow();
    check({ fastestRate: last(200) }, { fee: 150_000n }).toThrow(signedAsShownCopy.differs);
    check({ fastestRate: present(200) }, { fee: 150_000n }).not.toThrow();
  });

  describe('next to the coin of somebody else', () => {
    /** Our coin and theirs pay 60,000 sats; the present rate is 2 sat/vB. */
    function checkNextTo(script: Uint8Array, extra: Input, isKnown = true) {
      const { txid, coins: known } = parentWith([
        { script: ordinals, amount: 5_000n },
        { script, amount: 65_000n },
      ]);
      const witnessUtxo = { script: ordinals, amount: 5_000n };
      const tx = psbtOf(
        [
          {
            txid,
            index: 0,
            witnessUtxo,
            sighashType: DEFAULT,
            tapInternalKey: keys.taproot.slice(1),
          },
          { txid, index: 1, witnessUtxo: { script, amount: 65_000n }, ...extra },
        ],
        [{ script: payment, amount: 10_000n }]
      );
      const request = signingRequestOf([0]);
      const { plan, shown } = shownRequest({ tx, keys, wallet, request, isFeeKnown: isKnown });
      const network = new Map(
        [...known].filter(([outpoint]) => isKnown || outpoint.endsWith(':0'))
      );
      const after = sign({ tx, plan });
      return (seen: Partial<ShownRequest>) =>
        expect(() =>
          assertSignedAsShown(
            tx,
            after,
            {
              ...shown,
              fastestRate: present(2),
              ...seen,
              ticked: [...shown.ticked, ...(seen.ticked ?? [])],
            },
            oursWith(network)
          )
        );
    }
    const ticked = { highFee: boxOf(60_000n), ticked: ['high'] };

    it.each(oversizedInputs)('needs its box with a $name', ({ script, extra }) => {
      const check = checkNextTo(script, extra);
      check({}).toThrow(signedAsShownCopy.differs);
      check(ticked).not.toThrow();
    });

    it('needs its box when that coin is not known', () => {
      const { script, witnessScript } = largeScriptCoin;
      checkNextTo(script, { witnessScript })({}).not.toThrow();
      const check = checkNextTo(script, { witnessScript }, false);
      check({}).toThrow(signedAsShownCopy.differs);
      check(ticked).not.toThrow();
    });
  });

  describe('with what each signature fixes', () => {
    const { script, witnessScript } = largeScriptCoin;
    /** Our 70,000 sats, a small coin of others with a large script, and two outputs. */
    function checkWith(type: number) {
      const { txid, coins: network } = parentWith([
        { script: ordinals, amount: 70_000n },
        { script, amount: 330n },
      ]);
      const tx = psbtOf(
        [
          {
            txid,
            index: 0,
            witnessUtxo: { script: ordinals, amount: 70_000n },
            sighashType: type,
            tapInternalKey: keys.taproot.slice(1),
          },
          { txid, index: 1, witnessUtxo: { script, amount: 330n }, witnessScript },
        ],
        [
          { script: payment, amount: 5_000n },
          { script: payment, amount: 5_000n },
        ]
      );
      const request = signingRequestOf([0]);
      const { plan, shown } = shownRequest({ tx, keys, wallet, request, allowed });
      const after = sign({ tx, plan });
      return (seen: Partial<ShownRequest>) =>
        expect(() =>
          assertSignedAsShown(
            tx,
            after,
            { ...shown, fastestRate: present(2), ...seen },
            oursWith(network)
          )
        );
    }

    it.each([
      // With ALL it is the fee of the request, whose other coin adds 330 sats.
      ['ALL with ANYONECANPAY', ALL_ANYONECANPAY, 60_330n, 60_000n],
      ['SINGLE with ANYONECANPAY', SINGLE_ANYONECANPAY, 65_000n, 60_330n],
    ])('needs its box next to a coin that %s does not fix', (_, type, fee, lower) => {
      const checkSeen = checkWith(type);
      checkSeen({}).toThrow(signedAsShownCopy.differs);
      checkSeen({ highFee: boxOf(fee), ticked: ['high'] }).not.toThrow();
      checkSeen({ highFee: boxOf(fee) }).toThrow(signedAsShownCopy.differs);
      checkSeen({ highFee: boxOf(lower), ticked: ['high'] }).toThrow(signedAsShownCopy.differs);
    });

    it.each([
      ['DEFAULT', DEFAULT],
      ['ALL', ALL],
      ['SINGLE', SINGLE],
    ])('has the size of a coin that %s fixes', (_, type) => {
      checkWith(type)({}).not.toThrow();
    });

    const outputs = [
      { script: payment, amount: 5_000n },
      { script: payment, amount: 64_000n },
    ];
    function checkRequest(...args: Parameters<typeof requestOf>) {
      const { network, shown, ...request } = requestOf(...args);
      return (seen: Partial<ShownRequest>) => {
        const screen = { ...shown, fastestRate: present(2), ...seen };
        return expect(() =>
          assertSignedAsShown(request.tx, sign(request), screen, oursWith(network))
        );
      };
    }

    it('needs its box for an output that SINGLE does not fix', () => {
      const typed = { ...spend(ordinals, 70_000n), type: SINGLE };
      const checkSeen = checkRequest([typed], outputs, [0]);
      checkSeen({}).toThrow(signedAsShownCopy.differs);
      checkSeen({ highFee: boxOf(65_000n), ticked: ['high'] }).not.toThrow();
    });

    it('counts a coin of ours that is not signed next to SINGLE', () => {
      const typed = { ...spend(ordinals, 5_000n), type: SINGLE };
      const checkSeen = checkRequest([typed, spend(payment, 65_000n)], outputs, [0]);
      checkSeen({}).toThrow(signedAsShownCopy.differs);
      checkSeen({ highFee: boxOf(65_000n), ticked: ['high'] }).not.toThrow();
    });

    it('needs the box of the highest fee, a usual one next to a very high one too', () => {
      const coins = [spend(ordinals, 40_000n), spend(payment, 3_000n)];
      const typed = coins.map(coin => ({ ...coin, type: ALL_ANYONECANPAY }));
      const five = { script: payment, amount: 5_000n };
      const checkSeen = checkRequest(typed, [five, five], [0, 1]);
      // At 200 sat/vB, the limit without any rate.
      const seen = { fastestRate: null, ticked: ['high'] };
      checkSeen(seen).toThrow(signedAsShownCopy.differs);
      checkSeen({ ...seen, highFee: boxOf(30_000n) }).toThrow(signedAsShownCopy.differs);
      checkSeen({ ...seen, highFee: boxOf(33_000n) }).not.toThrow();
    });

    it('takes no box that names more than the highest fee', () => {
      const typed = [{ ...spend(ordinals, 70_000n), type: SINGLE_ANYONECANPAY }];
      const checkSeen = checkRequest(typed, outputs, [0]);
      checkSeen({ highFee: boxOf(65_000n), ticked: ['high'] }).not.toThrow();
      checkSeen({ highFee: boxOf(65_001n), ticked: ['high'] }).toThrow(signedAsShownCopy.differs);
    });

    it('needs the box of the highest fee of several', () => {
      const coins = [spend(ordinals, 70_000n), spend(ordinals, 99_000n)];
      const typed = coins.map(coin => ({ ...coin, type: SINGLE_ANYONECANPAY }));
      const checkSeen = checkRequest(typed, outputs, [0, 1]);
      checkSeen({ highFee: boxOf(65_000n), ticked: ['high'] }).toThrow(signedAsShownCopy.differs);
      checkSeen({ highFee: boxOf(100_000n), ticked: ['high'] }).not.toThrow();
    });
  });

  it('is agreed to when the signed transaction is larger than the dialog could tell', () => {
    const highFee = boxOf(900n);
    check({ highFee, ticked: ['high'] }, { fee: 900n }).not.toThrow();
    check({ highFee }, { fee: 900n }).toThrow(signedAsShownCopy.differs);
  });
});

describe('a coin the network does not vouch for', () => {
  const paid = [{ script: payment, amount: 900n }];
  const spent = [spend(payment, 100n), spend(ordinals, 200n), spend(foreign, 1_000n)];
  function checked(signAtIndex: number[], type: number | undefined, known: number[]) {
    const typed = spent.map((coin, position) =>
      signAtIndex.includes(position) ? { ...coin, type } : coin
    );
    const isFeeKnown = known.length === spent.length;
    const { network, txid, ...request } = requestOf(
      typed,
      paid,
      signAtIndex,
      undefined,
      isFeeKnown
    );
    const has = new Map(known.flatMap(at => [...network].filter(([id]) => id === `${txid}:${at}`)));
    return expect(() =>
      assertSignedAsShown(request.tx, sign(request), request.shown, oursWith(has))
    );
  }

  it.each([
    ['taproot, DEFAULT', [1], DEFAULT],
    ['taproot, ALL', [1], ALL],
    ['taproot, no type named', [1], undefined],
  ])('needs no proof when every signature is of the kind %s', (_, positions, type) => {
    checked(positions, type, []).not.toThrow();
  });

  it('needs no tick when the signatures fix the fee the request names, and ours are known', () => {
    const typed = spent.map((coin, position) => (position === 1 ? { ...coin, type: ALL } : coin));
    const { network, txid, shown, ...request } = requestOf(typed, paid, [1], undefined, false);
    const { unknownFee } = shown;
    if (!unknownFee) throw new Error('The dialog knows no coin');
    // The dialog knew the coins of ours: positions 0 and 1.
    const seen = { ...shown, unknownFee: { ...unknownFee, token: null }, ticked: [] };
    const signed = sign(request);
    function check(known: number[], screen: ShownRequest = seen) {
      const has = [...network].filter(([id]) => known.some(at => id === `${txid}:${at}`));
      return expect(() => assertSignedAsShown(request.tx, signed, screen, oursWith(new Map(has))));
    }
    check([0, 1]).not.toThrow();
    check([0]).toThrow(signedAsShownCopy.differs);
    check([1]).toThrow(signedAsShownCopy.differs);
    check([0, 1], { ...seen, unknownFee: { ...seen.unknownFee, named: 1n } }).toThrow(
      signedAsShownCopy.differs
    );
  });

  it('needs a tick when a signature leaves the fee open, also when ours are known', () => {
    const typed = spent.map((coin, position) =>
      position === 1 ? { ...coin, type: SINGLE } : coin
    );
    const outputs = [...paid, { script: ordinals, amount: 0n }];
    const { network, txid, shown, ...request } = requestOf(typed, outputs, [1], undefined, false);
    const { unknownFee } = shown;
    if (!unknownFee) throw new Error('The dialog knows no coin');
    const signed = sign(request);
    const ours = new Map([...network].filter(([id]) => id !== `${txid}:2`));
    function check(screen: ShownRequest) {
      return expect(() => assertSignedAsShown(request.tx, signed, screen, oursWith(ours)));
    }
    check(shown).not.toThrow();
    check({ ...shown, unknownFee: { ...unknownFee, token: null }, ticked: [] }).toThrow(
      signedAsShownCopy.differs
    );
  });

  it('needs the box of its fee, with a tick and the fee the request names', () => {
    for (const [type, named] of [
      [ALL, 400n],
      [SINGLE, null],
    ] as const) {
      const typed = spent.map((coin, position) => (position === 1 ? { ...coin, type } : coin));
      const outputs = [...paid, { script: ordinals, amount: 0n }];
      const { network, shown, ...request } = requestOf(typed, outputs, [1], undefined, false);
      const { unknownFee } = shown;
      if (!unknownFee) throw new Error('The dialog knows no coin');
      expect(unknownFee.named).toBe(named);
      const signed = sign(request);
      function check(seen: ShownRequest, has = new Map() as typeof network) {
        return expect(() => assertSignedAsShown(request.tx, signed, seen, oursWith(has)));
      }
      check(shown).not.toThrow();
      check({ ...shown, ticked: [] }).toThrow(signedAsShownCopy.differs);
      const withoutBox = { ...shown, unknownFee: { ...unknownFee, token: null }, ticked: [] };
      check(withoutBox).toThrow(signedAsShownCopy.differs);
      check({ ...shown, unknownFee: null }).toThrow(signedAsShownCopy.differs);
      check({ ...shown, unknownFee: { ...unknownFee, named: 1n } }).toThrow(
        signedAsShownCopy.differs
      );
      // Shown, so ticked, also when the network has every coin by now.
      check({ ...shown, ticked: [] }, network).toThrow(signedAsShownCopy.differs);
      check({ ...shown, unknownFee: null, ticked: [] }, network).not.toThrow();
    }
  });

  it.each([
    ['taproot, ALL with ANYONECANPAY', [1], ALL_ANYONECANPAY],
    ['P2WPKH', [0], ALL],
    ['P2WPKH next to taproot', [0, 1], ALL],
  ])('needs a proof next to a signature of the kind %s', (_, positions, type) => {
    checked(positions, type, [0, 1]).toThrow(signedAsShownCopy.differs);
    checked(positions, type, [0, 1, 2]).not.toThrow();
  });

  it('needs a proof next to an input of ours that is already signed', () => {
    const { network, tx } = requestOf([spend(payment, 100n), spend(ordinals, 1_200n)], paid);
    tx.signIdx(segwitKey.privateKey, 0);
    const request = signingRequestOf([1]);
    const { plan, shown } = shownRequest({ tx, keys, wallet, request, allowed });
    expect(plan.targets.map(({ position }) => position)).toEqual([1]);
    const signed = sign({ tx, plan });
    expect(() => assertSignedAsShown(tx, signed, shown, oursWith(new Map()))).toThrow(
      signedAsShownCopy.differs
    );
    expect(() => assertSignedAsShown(tx, signed, shown, oursWith(network))).not.toThrow();
  });

  it('is proven by the transaction it comes from, and by no other one', () => {
    const { network, tx, plan, shown } = requestOf(spent, paid, [0]);
    const signed = sign({ tx, plan });
    const other = parentWith([
      { script: payment, amount: 100n },
      { script: ordinals, amount: 200n },
      { script: foreign, amount: 999n },
    ]);
    for (const [outpoint, coin] of network) {
      if (coin.state !== 'found') throw new Error('The spec serves every coin');
      const [{ parent }] = [...other.coins.values()].flatMap(read =>
        read.state === 'found' ? [read] : []
      );
      const wrong = new Map([...network, [outpoint, { ...coin, parent }] as const]);
      expect(() => assertSignedAsShown(tx, signed, shown, oursWith(wrong))).toThrow(
        signedAsShownCopy.differs
      );
    }
    expect(() => assertSignedAsShown(tx, signed, shown, oursWith(network))).not.toThrow();
  });
});

/** Repeatable numbers (mulberry32), so a failing round fails again. */
function randomNumbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

describe('whatever the wallet signs is shown', () => {
  const random = randomNumbers(21);
  const rounds = Array.from({ length: 300 }, () => {
    const spent = Array.from({ length: 1 + random(4) }, () => ({
      coin: coins[random(coins.length)],
      amount: BigInt(1_000 + random(9_000)),
      type: types[random(types.length)],
    }));
    const paid = Array.from({ length: 1 + random(4) }, () => ({
      script: [payment, ordinals, nested.script, foreign][random(4)],
      amount: BigInt(600 + random(9_000)),
    }));
    const contents = spent.map(() => contentsToFind[random(contentsToFind.length)]);
    const request = requestOf(
      spent,
      paid,
      undefined,
      outpoint => contents[Number(outpoint.split(':')[1])]
    );
    return { spent, paid, contents, ...request };
  }).filter(({ plan }) => plan.refusal === null);

  /** The transaction with something else wherever the type of the signature at `position` allows it. */
  function changedAround(signed: btc.Transaction, position: number, type = DEFAULT) {
    const isSingle = type === SINGLE || type === SINGLE_ANYONECANPAY;
    const isOtherInputFree = type === SINGLE_ANYONECANPAY || type === ALL_ANYONECANPAY;
    const inputs = Array.from({ length: signed.inputsLength }, (_, at): Input => {
      const { index, sighashType, txid: coin, witnessUtxo, ...input } = signed.getInput(at);
      if (isOtherInputFree && at !== position) {
        const witnessUtxoOfOthers = { script: foreign, amount: 1_000n };
        return { txid: 'cd'.repeat(32), index: at, witnessUtxo: witnessUtxoOfOthers };
      }
      const { redeemScript, tapInternalKey, witnessScript } = input;
      return {
        index,
        sighashType,
        txid: coin,
        witnessUtxo,
        redeemScript,
        tapInternalKey,
        witnessScript,
      };
    });
    const outputs = Array.from({ length: signed.outputsLength }, (_, vout) => {
      const { amount = 0n, script = foreign } = signed.getOutput(vout);
      return { amount, script: isSingle && vout !== position ? foreign : script };
    });
    const other = psbtOf(inputs, outputs);
    const { partialSig, tapKeySig } = signed.getInput(position);
    other.updateInput(position, { partialSig, tapKeySig }, true);
    return other;
  }

  it('for any mix of coins, types and outputs', () => {
    expect(rounds.length).toBeGreaterThan(100);
    for (const { spent, paid, contents, tx, txid, network, plan, shown } of rounds) {
      const signed = sign({ tx, plan });
      expect(() => assertSignedAsShown(tx, signed, shown, oursWith(network))).not.toThrow();
      for (const { position, type } of plan.targets.map(({ position }) => ({
        position,
        type: spent[position].type,
      }))) {
        const other = changedAround(signed, position, type);
        expect(carriesOwnSignature(other, position, keys)).toBe(true);
        const isAlone = type === SINGLE_ANYONECANPAY || type === ALL_ANYONECANPAY;
        const given = spent
          .filter(({ coin }, at) => isOurs(coin) && (!isAlone || at === position))
          .map(({ amount }) => amount);
        const back = paid
          .filter((_, vout) => other.getOutput(vout).script?.join() === paid[vout].script.join())
          .filter(({ script }) => script === payment || script === ordinals)
          .map(({ amount }) => amount);
        const card = shown.amounts.groups.find(({ positions }) => positions.includes(position));
        const onCard = sumOf((card?.amounts ?? []).map(({ amount }) => amount));
        expect(onCard).toBeGreaterThanOrEqual(sumOf(given) - sumOf(back));
      }
      const named = shown.amounts.groups.flatMap(({ positions, spentWith }) => [
        ...positions,
        ...spentWith,
      ]);
      spent.forEach(({ coin, amount }, position) => {
        if (isOurs(coin)) expect(named).toContain(position);
        if (coin.whose === 'own-rules') {
          expect(shown.amounts.ownRules).toContainEqual({
            position,
            outpoint: `${txid}:${position}`,
            ...row(coin.script, amount),
          });
        }
        if (coin.whose === 'second-own-rules') {
          expect(shown.amounts.unsigned).toContainEqual(
            expect.objectContaining({ position, spentBy: 'own-rules' })
          );
        }
        if (coin.whose === 'second-account') {
          expect(shown.amounts.unsigned).toContainEqual({
            position,
            ...row(coin.script, amount),
            outpoint: `${txid}:${position}`,
            spentBy: 'our-key',
            signedFor: null,
            carries: assetsCarried(contents[position]),
          });
        }
      });
    }
  });

  /**
   * The data once for each value in it, with that value changed, taken away, or
   * said twice. The names of assets are what the check cannot know.
   */
  function* changedOnce(data: unknown, path: string[] = []): Generator<[string, unknown]> {
    const place = path.join('.');
    if (/\.(token|name|fullName|names\.\d+)$/u.test(`.${place}`)) return;
    if (Array.isArray(data)) {
      for (const [at, item] of data.entries()) {
        const without = data.filter((_, other) => other !== at);
        yield [`${place} without ${at}`, without];
        yield [`${place} with ${at} twice`, [...data, item]];
        for (const [where, changed] of changedOnce(item, [...path, String(at)])) {
          yield [where, data.map((other, position) => (position === at ? changed : other))];
        }
      }
    } else if (typeof data === 'object' && data !== null && !(data instanceof Uint8Array)) {
      for (const [key, value] of Object.entries(data)) {
        for (const [where, changed] of changedOnce(value, [...path, key])) {
          yield [where, { ...data, [key]: changed }];
        }
      }
      if (/(open|exchange|protectedOutput)$/u.test(place)) yield [`${place} gone`, null];
    } else if (typeof data === 'bigint') yield [place, data + 1n];
    // Eight more is no position here and no sighash type.
    else if (typeof data === 'number') yield [place, data + 8];
    else if (typeof data === 'boolean') yield [place, !data];
    else if (typeof data === 'string') yield [place, `${data}x`];
  }
  /** What is on screen, without what the signer adds to its plan and nobody reads. */
  function onScreen(shown: ShownRequest) {
    return {
      ...shown,
      inputs: shown.inputs.map(({ amount, outpoint, position, sighashType }) => ({
        amount,
        outpoint,
        position,
        sighashType,
      })),
      // The content of a coin that is neither signed nor ours stands nowhere else.
      contents: shown.contents.filter(
        ({ position }) =>
          shown.inputs.some(input => input.position === position) ||
          shown.amounts.unsigned.some(coin => coin.position === position)
      ),
    };
  }

  it('or it is not handed out', () => {
    const places = new Set<string>();
    for (const { tx, network, plan, shown } of rounds.slice(0, 60)) {
      const signed = sign({ tx, plan });
      const complete = onScreen(shown);
      const check = oursWith(network);
      expect(() => assertSignedAsShown(tx, signed, complete, check)).not.toThrow();
      for (const [where, other] of changedOnce(complete)) {
        // The same content or tick once more says nothing else.
        if (/^(contents|ticked) with \d/u.test(where)) continue;
        const [, at] = /^contents\.(\d+)\.carries/u.exec(where) ?? [];
        if (at !== undefined) {
          // What a coin carries decides nothing where all of it comes back to the account, and
          // two kinds of assets can go the same way.
          const { position } = complete.contents[Number(at)];
          const named = [...complete.change.assets, ...complete.change.info];
          if (!named.some(coin => coin.position === position) || where.endsWith('.kind')) continue;
        }
        places.add(where.replaceAll(/\d+/gu, 'n'));
        expect(() => assertSignedAsShown(tx, signed, other as ShownRequest, check), where).toThrow(
          signedAsShownCopy.differs
        );
      }
    }
    expect([...places].sort()).toMatchInlineSnapshot(`
      [
        "amounts.groups with n twice",
        "amounts.groups without n",
        "amounts.groups.n.amounts with n twice",
        "amounts.groups.n.amounts without n",
        "amounts.groups.n.amounts.n.address",
        "amounts.groups.n.amounts.n.amount",
        "amounts.groups.n.positions with n twice",
        "amounts.groups.n.positions without n",
        "amounts.groups.n.positions.n",
        "amounts.groups.n.protectedOutput gone",
        "amounts.groups.n.protectedOutput.address",
        "amounts.groups.n.protectedOutput.amount",
        "amounts.groups.n.spentWith with n twice",
        "amounts.groups.n.spentWith without n",
        "amounts.groups.n.spentWith.n",
        "amounts.ownRules with n twice",
        "amounts.ownRules without n",
        "amounts.ownRules.n.address",
        "amounts.ownRules.n.amount",
        "amounts.ownRules.n.outpoint",
        "amounts.ownRules.n.position",
        "amounts.sent",
        "amounts.unsigned with n twice",
        "amounts.unsigned without n",
        "amounts.unsigned.n.address",
        "amounts.unsigned.n.amount",
        "amounts.unsigned.n.carries.assets with n twice",
        "amounts.unsigned.n.carries.assets without n",
        "amounts.unsigned.n.carries.assets.n.asset.kind",
        "amounts.unsigned.n.carries.assets.n.inSentence",
        "amounts.unsigned.n.carries.assets.n.isSeveral",
        "amounts.unsigned.n.carries.assets.n.namedKind",
        "amounts.unsigned.n.carries.isComplete",
        "amounts.unsigned.n.outpoint",
        "amounts.unsigned.n.position",
        "amounts.unsigned.n.spentBy",
        "change.assets with n twice",
        "change.assets without n",
        "change.assets.n.assets with n twice",
        "change.assets.n.assets without n",
        "change.assets.n.assets.n.isSeveral",
        "change.assets.n.assets.n.kind",
        "change.assets.n.assets.n.targets with n twice",
        "change.assets.n.assets.n.targets without n",
        "change.assets.n.assets.n.targets.n.isCertain",
        "change.assets.n.assets.n.targets.n.isOnlyForRunes",
        "change.assets.n.assets.n.targets.n.output.address",
        "change.assets.n.assets.n.targets.n.output.script",
        "change.assets.n.assets.n.targets.n.output.vout",
        "change.assets.n.assets.n.targets.n.reason",
        "change.assets.n.exchange gone",
        "change.assets.n.exchange.address",
        "change.assets.n.exchange.amount",
        "change.assets.n.isWholeCoin",
        "change.assets.n.outpoint",
        "change.assets.n.position",
        "change.assets.n.price",
        "change.assets.n.value",
        "change.info with n twice",
        "change.info without n",
        "change.info.n.assets with n twice",
        "change.info.n.assets without n",
        "change.info.n.assets.n.isSeveral",
        "change.info.n.assets.n.kind",
        "change.info.n.assets.n.targets with n twice",
        "change.info.n.assets.n.targets without n",
        "change.info.n.assets.n.targets.n.isCertain",
        "change.info.n.assets.n.targets.n.isOnlyForRunes",
        "change.info.n.assets.n.targets.n.output.address",
        "change.info.n.assets.n.targets.n.output.script",
        "change.info.n.assets.n.targets.n.output.vout",
        "change.info.n.assets.n.targets.n.reason",
        "change.info.n.outpoint",
        "change.info.n.position",
        "change.open gone",
        "change.open.kind",
        "change.open.output.address",
        "change.open.output.amount",
        "contents without n",
        "contents.n.carries.assets with n twice",
        "contents.n.carries.assets without n",
        "contents.n.carries.assets.n.inSentence",
        "contents.n.carries.assets.n.isSeveral",
        "contents.n.carries.assets.n.namedKind",
        "contents.n.carries.isComplete",
        "contents.n.outpoint",
        "contents.n.position",
        "inputs with n twice",
        "inputs without n",
        "inputs.n.amount",
        "inputs.n.outpoint",
        "inputs.n.position",
        "inputs.n.sighashType",
        "ticked without n",
        "ticked.n",
      ]
    `);
  });

  it('or it is not handed out: a card, a line or a box too many', () => {
    const extra = {
      positions: [],
      spentWith: [],
      amounts: [row(payment, -5n)],
      protectedOutput: null,
    };
    for (const { tx, network, plan, shown } of rounds.slice(0, 60)) {
      const { amounts, change } = shown;
      const [{ position, outpoint }] = plan.targets;
      const box = {
        position,
        outpoint,
        assets: [
          { name: 'A', kind: 'other' as const, behindCount: null, isSeveral: false, targets: [] },
        ],
        value: 1n,
        isWholeCoin: false,
        price: null,
        exchange: null,
        token: 'a',
      };
      const others: ShownRequest[] = [
        { ...shown, amounts: { ...amounts, groups: [...amounts.groups, extra] } },
        {
          ...shown,
          change: { ...change, assets: [...change.assets, box] },
          ticked: [...shown.ticked, 'a'],
        },
      ];
      for (const other of others) {
        expect(() => assertSignedAsShown(tx, sign({ tx, plan }), other, oursWith(network))).toThrow(
          signedAsShownCopy.differs
        );
      }
    }
  });
});

describe('a transaction the signer hands back', () => {
  const spent = [spend(policy.script, 1_000n, ALL)];
  const paid = [
    { script: payment, amount: 300n },
    { script: foreign, amount: 600n },
  ];

  it('is the one of the request, down to its lock time and the outputs of others', () => {
    const { network, plan, shown, tx } = requestOf(spent, paid);
    function check(outputs: Paid[], lockTime: number) {
      const other = new btc.Transaction({ lockTime });
      other.addInput(tx.getInput(0) as Input);
      for (const output of outputs) other.addOutput(output);
      assertSignedAsShown(tx, sign({ tx: other, plan }), shown, oursWith(network));
    }
    const elsewhere = { script: btc.p2wsh(btc.p2pk(foreignKey.publicKey)).script, amount: 600n };
    expect(() => check(paid, 0)).not.toThrow();
    expect(() => check(paid, 21)).toThrow(signedAsShownCopy.differs);
    expect(() => check([paid[0], elsewhere], 0)).toThrow(signedAsShownCopy.differs);
  });

  it('has one type for all new signatures of an input', () => {
    const { network, plan, shown, tx } = requestOf(spent, paid);
    const signed = sign({ tx, plan });
    signed.signIdx(foreignKey.privateKey, 0);
    const { partialSig = [] } = signed.getInput(0);
    expect(partialSig).toHaveLength(2);
    expect(() => assertSignedAsShown(tx, signed, shown, oursWith(network))).not.toThrow();
    for (const odd of [0, 1]) {
      const changed = btc.Transaction.fromPSBT(tx.toPSBT());
      const signatures = partialSig.map(([publicKey, signature], at) => [
        publicKey,
        at === odd ? Uint8Array.from([...signature.slice(0, -1), SINGLE]) : signature,
      ]);
      changed.updateInput(0, { partialSig: signatures as typeof partialSig }, true);
      expect(() => assertSignedAsShown(tx, changed, shown, oursWith(network))).toThrow(
        signedAsShownCopy.differs
      );
    }
  });
});

describe('an asset on a coin, by the sighash type of its signature', () => {
  const { NONE, NONE_ANYONECANPAY } = btc.SigHash;
  /** ANYONECANPAY alone, which is no sighash type. */
  const flagAlone = 0x80;
  const stays: string[] = [];
  const leaves = ['foreign'];
  const canChange = ['can-change'];
  const leavesAndCanChange = ['foreign', 'can-change'];
  /** The reasons with a tick when the asset comes home and when it goes to a stranger; `null`: refused. */
  type Reasons = [home: string[], stranger: string[]] | null;
  const byType: [name: string, type: number, now: Reasons, before: Reasons][] = [
    ['DEFAULT', DEFAULT, [stays, leaves], [stays, leaves]],
    ['ALL', ALL, [stays, leaves], [stays, leaves]],
    ['SINGLE', SINGLE, [stays, leaves], [canChange, canChange]],
    ['NONE', NONE, null, [canChange, canChange]],
    ['DEFAULT with ANYONECANPAY', flagAlone, null, [canChange, canChange]],
    [
      'ALL with ANYONECANPAY',
      ALL_ANYONECANPAY,
      [canChange, leavesAndCanChange],
      [canChange, leavesAndCanChange],
    ],
    [
      'SINGLE with ANYONECANPAY',
      SINGLE_ANYONECANPAY,
      [canChange, canChange],
      [canChange, canChange],
    ],
    ['NONE with ANYONECANPAY', NONE_ANYONECANPAY, null, [canChange, canChange]],
  ];
  const forms = [
    ['P2TR', ordinals],
    ['P2WPKH', payment],
  ] as const;
  const inscribed: SignedInputContent = { state: 'assets', assets: assetDetails.inscription };
  function contentOf(outpoint: string): SignedInputContent {
    return outpoint.endsWith(':0') ? inscribed : { state: 'plain' };
  }

  /** The older signature of input 0 with exactly this type in its bytes. */
  function signBefore(tx: btc.Transaction, script: Uint8Array, type: number) {
    const { privateKey, publicKey } = script === ordinals ? taprootKey : segwitKey;
    const isNamed = type !== flagAlone && !(type === DEFAULT && script === payment);
    const named = isNamed ? type : ALL;
    tx.updateInput(0, { sighashType: named }, true);
    tx.signIdx(privateKey, 0, [named]);
    if (isNamed) return;
    const { partialSig = [], tapKeySig = new Uint8Array() } = tx.getInput(0);
    if (script === ordinals) {
      const typed = Uint8Array.from([...tapKeySig.slice(0, 64), type]);
      tx.updateInput(0, { tapKeySig: typed }, true);
    } else {
      const [[, signature]] = partialSig;
      const typed = Uint8Array.from([...signature.slice(0, -1), type]);
      // The library keeps the signature a key has, so that one goes first.
      tx.updateInput(0, { partialSig: undefined }, true);
      tx.updateInput(0, { partialSig: [[publicKey, typed]] }, true);
    }
  }
  function requestWith(script: Uint8Array, type: number, when: 'now' | 'before', to: Uint8Array) {
    const paid = [
      { script: to, amount: 1_000n },
      { script: payment, amount: 900n },
    ];
    const isNow = when === 'now';
    const spent = [spend(script, 1_000n, isNow ? type : undefined), spend(payment, 1_000n)];
    const request = signingRequestOf(isNow ? undefined : [1]);
    const { network, tx } = requestOf(spent, paid, isNow ? undefined : [1]);
    if (!isNow) signBefore(tx, script, type);
    return { network, tx, ...shownRequest({ tx, keys, wallet, request, allowed, contentOf }) };
  }

  const rows = forms.flatMap(([form, script]) =>
    byType.flatMap(([name, type, now, before]) => [
      { form, script, name, type, when: 'now' as const, reasons: now },
      { form, script, name, type, when: 'before' as const, reasons: before },
    ])
  );
  it.each(rows)('$form, $name, signed $when', ({ name, script, type, when, reasons }) => {
    if (reasons === null) {
      expect(requestWith(script, type, when, payment).plan.refusal).not.toBeNull();
      return;
    }
    // An ECDSA signature has no type 0x00, so nobody knows what an older one with it fixes.
    const isNoType = name === 'DEFAULT' && script === payment && when === 'before';
    const expected = isNoType ? [canChange, canChange] : reasons;
    [payment, foreign].forEach((to, at) => {
      const { network, plan, shown, tx } = requestWith(script, type, when, to);
      expect(plan.refusal).toBeNull();
      const { assets } = shown.change;
      expect(
        assets.flatMap(risk => risk.assets.flatMap(({ targets }) => targets.map(t => t.reason)))
      ).toEqual(expected[at]);
      const signed = sign({ tx, plan });
      expect(() => assertSignedAsShown(tx, signed, shown, oursWith(network))).not.toThrow();
      if (assets.length === 0) return;
      const without = { ...shown, change: { ...shown.change, assets: [] }, ticked: [] };
      expect(() => assertSignedAsShown(tx, signed, without, oursWith(network))).toThrow(
        signedAsShownCopy.differs
      );
    });
  });

  it.each(
    forms.flatMap(([form, script]) => [
      { form, script, name: 'SINGLE', type: SINGLE, exchange: null },
      {
        form,
        script,
        name: 'SINGLE with ANYONECANPAY',
        type: SINGLE_ANYONECANPAY,
        exchange: 900n,
      },
    ])
  )(
    '$form, $name, larger than the output of ours it protects: can change',
    ({ script, type, exchange }) => {
      const spent = [spend(script, 1_000n, type), spend(payment, 1_000n)];
      const paid = [
        { script: payment, amount: 900n },
        { script: foreign, amount: 900n },
      ];
      const { network, tx } = requestOf(spent, paid);
      const request = signingRequestOf(undefined);
      const { plan, shown } = shownRequest({ tx, keys, wallet, request, allowed, contentOf });
      expect(shown.change.assets).toHaveLength(1);
      const [risk] = shown.change.assets;
      expect(risk.assets.flatMap(({ targets }) => targets.map(t => t.reason))).toEqual(canChange);
      expect(risk.exchange?.amount ?? null).toBe(exchange);
      const signed = sign({ tx, plan });
      expect(() => assertSignedAsShown(tx, signed, shown, oursWith(network))).not.toThrow();
    }
  );
});

describe('whose coins are spent', () => {
  function whoseWith(policyInputs: number[] | undefined, ...scripts: Uint8Array[]) {
    const { plan, tx } = requestOf(
      scripts.map(script => spend(script, 1_000n)),
      [{ script: foreign, amount: 900n }],
      [0]
    );
    return whoseCoins({ plan, inputs: getPsbtTxInputs(tx), wallet, addressOf, policyInputs });
  }
  function whose(...scripts: Uint8Array[]) {
    return whoseWith(undefined, ...scripts);
  }

  it('is home alone with coins of the payment and ordinals address', () => {
    expect(whose(payment)).toBe('home');
    expect(whose(payment, ordinals)).toBe('home');
  });

  it('is with others when no key of ours can spend one', () => {
    expect(whose(payment, foreign)).toBe('with-others');
  });

  it.each([
    ['of another account', secondPayment],
    ['of another form of address of this account', nested.script],
    ['that a key of others can spend too', policy.script],
  ])('is elsewhere with one %s, whoever spends coins too', (_, script) => {
    expect(whose(payment, script)).toBe('elsewhere');
    expect(whose(payment, foreign, script)).toBe('elsewhere');
  });

  it('is home alone when the policy of the request locks every one', () => {
    expect(whoseWith([0, 1], policy.script, policy.script)).toBe('home');
  });

  it('is with others when no key of ours can spend the one the policy does not lock', () => {
    expect(whoseWith([0], policy.script, foreign)).toBe('with-others');
  });

  it.each([
    ['of the payment address', payment],
    ['of the ordinals address', ordinals],
    ['of another account', secondPayment],
    ['that a key of others can spend too', policy.script],
  ])('is elsewhere with one %s that the policy does not lock', (_, script) => {
    expect(whoseWith([0], policy.script, script)).toBe('elsewhere');
    expect(whoseWith([0], policy.script, foreign, script)).toBe('elsewhere');
  });
});
