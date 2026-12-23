import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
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
import { addressOnMainnet, shownRequest } from '@tests/unit/shown-request';

import { assetDetails } from '@app/features/plain-send-coins/plain-send-coins.fixtures';

import { signingRequestOf } from './psbt-signing-plan';
import type { ShownRequest } from './psbt-signing.types';
import type { AmountGroup } from './signed-amounts';
import { assertSignedAsShown, signedAsShownCopy } from './signed-as-shown';

type Input = Parameters<btc.Transaction['addInput']>[0];
const keys = { segwit: segwitKey.publicKey, taproot: taprootKey.publicKey };
const txid = 'ab'.repeat(32);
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
const secondPayment = btc.p2wpkh(secondAccountKeys.segwit.publicKey).script;

function addressOf(script: Uint8Array): string {
  const address = addressOnMainnet(script);
  if (!address) throw new Error('The spec uses a script without an address');
  return address;
}

/** What a coin adds to its input besides the output it spends. */
interface Coin {
  whose: 'our-key' | 'own-rules' | 'second-account' | 'foreign';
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
  { whose: 'foreign', script: foreign },
];
function isOurs({ whose }: Coin) {
  return whose === 'our-key' || whose === 'second-account';
}
const wallet = {
  own: new Set(coins.filter(isOurs).map(({ script }) => addressOf(script))),
  home: [addressOf(payment), addressOf(ordinals)],
};

const ours = { wallet, addressOf: addressOnMainnet };

interface Spent {
  coin: Coin;
  amount: bigint;
  type: number | undefined;
}
interface Paid {
  script: Uint8Array;
  amount: bigint;
}
function requestOf(spent: Spent[], paid: Paid[], signAtIndex?: number[]) {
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
  return { tx, ...shownRequest({ tx, keys, wallet, request, allowed }) };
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
          missing: [],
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
        missing: [],
        protectedOutput: null,
      },
      {
        positions: [0],
        spentWith: [1],
        amounts: [row(ordinals, 700n), row(payment, 400n)],
        missing: [],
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
        missing: [],
        protectedOutput: row(payment, 300n),
      },
      {
        positions: [1],
        spentWith: [],
        amounts: [row(nested.script, 500n), row(payment, -200n)],
        missing: [],
        protectedOutput: row(payment, 200n),
      },
    ]);
  });
});

describe('an own coin the request does not sign', () => {
  const paid = [{ script: payment, amount: 900n }];

  it.each([ALL, ALL_ANYONECANPAY, SINGLE])('is counted as given with type %i', type => {
    for (const script of [ordinals, nested.script, secondPayment]) {
      const { shown } = requestOf([spend(payment, 100n, type), spend(script, 1_000n)], paid, [0]);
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
      expect(shown.amounts.unsigned.map(({ position }) => position)).toEqual([1]);
      expect(shown.amounts.groups).toMatchObject([
        { positions: [], spentWith: [1], amounts: [row(payment, 1_000n)] },
        { positions: [0], amounts: [row(payment, -800n)] },
      ]);
    }
  });

  it('is named with its amount when it has rules of its own', () => {
    const { shown } = requestOf([spend(payment, 100n), spend(policy.script, 700n)], paid, [0]);
    expect(shown.amounts.unsigned).toEqual([
      {
        position: 1,
        outpoint: `${txid}:1`,
        ...row(policy.script, 700n),
        spentBy: 'own-rules',
        carries: nothing,
      },
    ]);
  });

  it('is not one that names our key and is not ours', () => {
    const tapLeafScript = btc.p2tr(
      segwitKey.publicKey.slice(1),
      btc.p2tr_pk(segwitKey.publicKey.slice(1)),
      undefined,
      true
    ).tapLeafScript;
    const other = btc.p2tr(foreignKey.publicKey.slice(1)).script;
    const tx = psbtOf([
      { txid, index: 0, witnessUtxo: { script: payment, amount: 100n } },
      { txid, index: 1, witnessUtxo: { script: other, amount: 100n }, tapLeafScript },
    ]);
    const { shown } = shownRequest({ tx, keys, wallet, request: signingRequestOf([0]) });
    expect(shown.amounts.unsigned).toEqual([]);
  });
});

describe('an own coin whose amount only the request says', () => {
  const paid = [{ script: payment, amount: 900n }];
  const tap = { tapInternalKey: taprootKey.publicKey.slice(1) };
  function requestWith(script: Uint8Array, type: number, unknownAmounts: number[]) {
    const tx = psbtOf(
      [
        {
          witnessUtxo: { script, amount: 100n },
          sighashType: type,
          ...(script === ordinals ? tap : {}),
        },
        { witnessUtxo: { script: secondPayment, amount: 1_000n } },
      ].map((input, index) => ({ txid, index, ...input })),
      paid
    );
    const request = signingRequestOf([0]);
    return { tx, ...shownRequest({ tx, keys, wallet, request, allowed, unknownAmounts }) };
  }

  it.each<[string, Uint8Array, number, boolean]>([
    ['P2WPKH, ALL', payment, ALL, false],
    ['P2WPKH, SINGLE', payment, SINGLE, false],
    ['P2WPKH, ALL with ANYONECANPAY', payment, ALL_ANYONECANPAY, false],
    ['taproot, DEFAULT', ordinals, DEFAULT, true],
    ['taproot, ALL', ordinals, ALL, true],
    ['taproot, SINGLE', ordinals, SINGLE, true],
    ['taproot, ALL with ANYONECANPAY', ordinals, ALL_ANYONECANPAY, false],
  ])('next to a signature of %s', (_, script, type, isFixed) => {
    const { tx, plan, coins: found, shown } = requestWith(script, type, [1]);
    const [group] = shown.amounts.groups;
    expect(group.missing).toEqual(isFixed ? [] : [addressOf(secondPayment)]);
    expect(group.amounts.some(({ address }) => address === addressOf(secondPayment))).toBe(isFixed);
    expect(shown.amounts.unsigned[0].amount).toBe(isFixed ? 1_000n : null);
    const signed = sign({ tx, plan });
    expect(() => assertSignedAsShown(tx, signed, { coins: found, shown }, ours)).not.toThrow();

    const other = requestWith(script, type, []).shown;
    const isSame = isFixed;
    const check = expect(() =>
      assertSignedAsShown(tx, signed, { coins: found, shown: other }, ours)
    );
    if (isSame) check.not.toThrow();
    else check.toThrow(signedAsShownCopy.differs);
  });

  it('has to be named on the card that lacks it', () => {
    const { tx, plan, coins: found, shown } = requestWith(payment, ALL, [1]);
    const groups = shown.amounts.groups.map(group => ({ ...group, missing: [] }));
    const other = { ...shown, amounts: { ...shown.amounts, groups } };
    expect(() =>
      assertSignedAsShown(tx, sign({ tx, plan }), { coins: found, shown: other }, ours)
    ).toThrow(signedAsShownCopy.differs);
  });

  it('is known when the request carries the transaction it comes from', () => {
    const parent = psbtOf(
      [{ txid, index: 0, witnessUtxo: { script: foreign, amount: 9_000n } }],
      [{ script: secondPayment, amount: 1_000n }]
    );
    const tx = psbtOf(
      [
        { txid, index: 0, witnessUtxo: { script: payment, amount: 100n } },
        {
          txid: bytesToHex(sha256(sha256(parent.unsignedTx)).reverse()),
          index: 0,
          nonWitnessUtxo: parent.unsignedTx,
        },
      ],
      paid
    );
    const { plan, shown } = shownRequest({ tx, keys, wallet, request: signingRequestOf([0]) });
    expect(plan.coins[1].isProven).toBe(true);
    expect(() =>
      assertSignedAsShown(tx, sign({ tx, plan }), { coins: [], shown }, ours)
    ).not.toThrow();
  });
});

describe('the content on screen', () => {
  const paid = [{ script: payment, amount: 900n }];
  const assets = [`${'1'.repeat(64)}i0`];
  const carrying = { ...assetDetails.inscription, inscriptionIds: assets };

  it('belongs to the coin of each input of ours, signed or not', () => {
    const spent = [spend(payment, 100n, ALL_ANYONECANPAY), spend(secondPayment, 1_000n)];
    const { tx } = requestOf(spent, paid, [0]);
    const {
      plan,
      coins: found,
      shown,
    } = shownRequest({
      tx,
      keys,
      wallet,
      allowed,
      request: signingRequestOf([0]),
      contentOf: () => ({ state: 'assets', assets: carrying }),
    });
    const signed = sign({ tx, plan });
    function check(other: ShownRequest) {
      return expect(() => assertSignedAsShown(tx, signed, { coins: found, shown: other }, ours));
    }
    check(shown).not.toThrow();
    for (const position of [0, 1]) {
      const contents = shown.contents.filter(coin => coin.position !== position);
      check({ ...shown, contents }).toThrow(signedAsShownCopy.differs);
    }
    expect(shown.change.assets.map(({ coin }) => coin)).toEqual([
      { position: 0, outpoint: `${txid}:0` },
    ]);
    const ofOther = shown.change.assets.map(asset => ({
      ...asset,
      coin: { position: 0, outpoint: `${txid}:1` },
    }));
    check({ ...shown, change: { ...shown.change, assets: ofOther } }).toThrow(
      signedAsShownCopy.differs
    );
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
    return { spent, paid, ...requestOf(spent, paid) };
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
    for (const { spent, paid, tx, plan, coins: found, shown } of rounds) {
      const signed = sign({ tx, plan });
      expect(() => assertSignedAsShown(tx, signed, { coins: found, shown }, ours)).not.toThrow();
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
          expect(shown.amounts.ownRules).toContainEqual({ position, ...row(coin.script, amount) });
        }
        if (coin.whose === 'second-account') {
          expect(shown.amounts.unsigned).toContainEqual({
            position,
            ...row(coin.script, amount),
            outpoint: `${txid}:${position}`,
            spentBy: 'our-key',
            carries: nothing,
          });
        }
      });
    }
  });

  it('or it is not handed out', () => {
    function withAmounts(shown: ShownRequest, amounts: Partial<ShownRequest['amounts']>) {
      return { ...shown, amounts: { ...shown.amounts, ...amounts } };
    }
    function withGroups(shown: ShownRequest, change: (group: AmountGroup) => AmountGroup) {
      return withAmounts(shown, { groups: shown.amounts.groups.map(change) });
    }
    const counts = { contents: 0, amounts: 0, output: 0, text: 0, unsigned: 0, ownRules: 0 };
    for (const { tx, plan, coins: found, shown } of rounds) {
      const signed = sign({ tx, plan });
      function expectHeldBack(other: ShownRequest) {
        expect(() => assertSignedAsShown(tx, signed, { coins: found, shown: other }, ours)).toThrow(
          signedAsShownCopy.differs
        );
      }
      for (const { position } of plan.targets) {
        expectHeldBack({
          ...shown,
          inputs: shown.inputs.filter(input => input.position !== position),
        });
      }
      expectHeldBack(withAmounts(shown, { groups: [] }));
      const [swapped, ...others] = shown.contents;
      if (others.length > 0 && plan.targets.some(({ position }) => position === 0)) {
        counts.contents += 1;
        const contents = [{ ...swapped, outpoint: others[0].outpoint }, ...others];
        expectHeldBack({ ...shown, contents });
      }
      if (
        shown.amounts.groups.some(
          ({ amounts, positions }) => positions.length > 0 && amounts.length > 0
        )
      ) {
        counts.amounts += 1;
        expectHeldBack(withGroups(shown, group => ({ ...group, amounts: [] })));
      }
      if (shown.amounts.groups.some(({ protectedOutput }) => protectedOutput)) {
        counts.output += 1;
        expectHeldBack(withGroups(shown, group => ({ ...group, protectedOutput: null })));
      }
      if (shown.change.text) {
        counts.text += 1;
        expectHeldBack({ ...shown, change: { ...shown.change, text: null } });
      }
      if (shown.amounts.unsigned.length > 0) {
        counts.unsigned += 1;
        expectHeldBack(withAmounts(shown, { unsigned: [] }));
      }
      if (shown.amounts.ownRules.length > 0) {
        counts.ownRules += 1;
        expectHeldBack(withAmounts(shown, { ownRules: [] }));
      }
    }
    for (const count of Object.values(counts)) expect(count).toBeGreaterThan(20);
  });
});
