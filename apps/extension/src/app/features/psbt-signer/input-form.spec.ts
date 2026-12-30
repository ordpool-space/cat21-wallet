import * as btc from '@scure/btc-signer';
import { foreignKey, psbtOf, segwitKey, taprootKey } from '@tests/unit/psbt-signing-wallet';

import { getPsbtTxInputs } from '@leather.io/bitcoin';

import { inputFormOf } from './input-form';

const { publicKey } = segwitKey;
const nested = btc.p2sh(btc.p2wpkh(publicKey));
const policy = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey, publicKey]));
const other = btc.p2wsh(btc.p2ms(1, [foreignKey.publicKey]));
const nestedPolicy = btc.p2sh(policy);
const legacyPolicy = btc.p2sh(btc.p2ms(1, [foreignKey.publicKey, publicKey]));

describe('how a coin that names our key can be spent', () => {
  it.each([
    ['P2WPKH', btc.p2wpkh(publicKey).script, {}, 'our-key', true],
    ['P2PKH', btc.p2pkh(publicKey).script, {}, 'our-key', false],
    ['P2SH-P2WPKH', nested.script, { redeemScript: nested.redeemScript }, 'our-key', true],
    ['P2TR', btc.p2tr(publicKey.slice(1)).script, {}, 'our-key', true],
    ['P2WSH', policy.script, { witnessScript: policy.witnessScript }, 'own-rules', true],
    [
      'P2SH-P2WSH',
      nestedPolicy.script,
      { redeemScript: nestedPolicy.redeemScript, witnessScript: policy.witnessScript },
      'own-rules',
      true,
    ],
    [
      'P2SH multisig',
      legacyPolicy.script,
      { redeemScript: legacyPolicy.redeemScript },
      'own-rules',
      false,
    ],
  ])('is known for %s', (_, script, input, spentBy, coversAmount) => {
    expect(inputFormOf(input, script, publicKey)).toEqual({ spentBy, coversAmount });
  });

  it.each([
    ['a P2SH without its redeem script', nested.script, {}],
    ['a P2SH with the script of another one', nested.script, { redeemScript: policy.script }],
    ['a P2WSH without its witness script', policy.script, {}],
    [
      'a P2WSH with the script of another one',
      policy.script,
      { witnessScript: other.witnessScript },
    ],
    [
      'a P2WSH whose script does not name our key',
      other.script,
      { witnessScript: other.witnessScript },
    ],
    ['a P2TR with another output key', btc.p2tr(foreignKey.publicKey.slice(1)).script, {}],
    ['a script without an address', btc.p2pk(publicKey).script, {}],
  ])('is not known for %s', (_, script, input) => {
    expect(inputFormOf(input, script, publicKey)).toBeNull();
  });
});

describe('a taproot coin whose request names scripts', () => {
  const ours = publicKey.slice(1);
  const theirs = foreignKey.publicKey.slice(1);
  const leaves = [
    btc.p2tr_pk(ours),
    btc.p2tr_pk(theirs),
    btc.p2tr_pk(taprootKey.publicKey.slice(1)),
  ];
  const tree = btc.p2tr(theirs, leaves, undefined, true);
  const { tapLeafScript = [] } = tree;
  const plain = btc.p2tr(ours).script;

  it('is one of our key when its address commits to a leaf with it, at any depth', () => {
    for (const { script } of leaves) expect(script).toHaveLength(34);
    const input = { tapInternalKey: tree.tapInternalKey, tapLeafScript };
    const expected = { spentBy: 'own-rules', coversAmount: true };
    expect(inputFormOf(input, tree.script, publicKey)).toEqual(expected);
    expect(inputFormOf(input, tree.script, taprootKey.publicKey)).toEqual(expected);
  });

  it.each([
    ['somebody else’s address', btc.p2tr(theirs).script],
    ['our address without scripts', plain],
  ])('is not known when the leaf does not belong to %s', (_, script) => {
    expect(inputFormOf({ tapLeafScript }, script, publicKey)).toBeNull();
    expect(inputFormOf({ tapInternalKey: ours, tapLeafScript }, script, publicKey)).toBeNull();
  });

  it('is not known when the control block has another parity or leaf version', () => {
    for (const change of [1, 2]) {
      const changed = tapLeafScript.map(([control, script]): (typeof tapLeafScript)[number] => [
        { ...control, version: control.version ^ change },
        script,
      ]);
      expect(inputFormOf({ tapLeafScript: changed }, tree.script, publicKey)).toBeNull();
    }
  });

  it('is not known when one of several leaves with our key does not belong to it', () => {
    const other = btc.p2tr(ours, btc.p2tr_pk(ours), undefined, true).tapLeafScript ?? [];
    expect(
      inputFormOf({ tapLeafScript: [...tapLeafScript, ...other] }, tree.script, publicKey)
    ).toBeNull();
  });
});

describe('a coin whose input is final', () => {
  const ours = publicKey.slice(1);
  const theirs = foreignKey.publicKey.slice(1);
  const txid = 'ab'.repeat(32);
  const ownRules = { spentBy: 'own-rules', coversAmount: true };
  type Input = Parameters<btc.Transaction['addInput']>[0];

  /** The input as finalizing leaves it: with its final scripts and without the others. */
  function finalOf(script: Uint8Array, extra: Input, privateKey = segwitKey.privateKey) {
    const witnessUtxo = { script, amount: 5_000n };
    const tx = psbtOf([{ txid, index: 0, witnessUtxo, ...extra }]);
    tx.signIdx(privateKey, 0);
    tx.finalizeIdx(0);
    const [input] = getPsbtTxInputs(tx);
    expect(input.witnessScript ?? input.redeemScript ?? input.tapLeafScript).toBeUndefined();
    return input;
  }
  const { redeemScript, witnessScript } = nestedPolicy;
  const ourLeaf = btc.p2tr(theirs, btc.p2tr_pk(ours), undefined, true);
  const theirLeaf = btc.p2tr(ours, btc.p2tr_pk(theirs), undefined, true);

  it.each([
    ['P2WSH', policy.script, finalOf(policy.script, { witnessScript })],
    [
      'P2SH-P2WSH',
      nestedPolicy.script,
      finalOf(nestedPolicy.script, { redeemScript, witnessScript }),
    ],
    ['a leaf with our key', ourLeaf.script, finalOf(ourLeaf.script, ourLeaf)],
    [
      'a leaf next to our key',
      theirLeaf.script,
      finalOf(theirLeaf.script, { tapLeafScript: theirLeaf.tapLeafScript }, foreignKey.privateKey),
    ],
  ])('shows its script in the final witness: %s', (_, script, input) => {
    expect(inputFormOf(input, script, publicKey)).toEqual(ownRules);
    expect(inputFormOf(input, script, taprootKey.publicKey)).toBeNull();
  });

  it('shows a legacy script in its final script', () => {
    const redeem = legacyPolicy.redeemScript ?? new Uint8Array();
    const finalScriptSig = btc.Script.encode([0, new Uint8Array(71), redeem]);
    expect(inputFormOf({ finalScriptSig }, legacyPolicy.script, publicKey)).toEqual({
      spentBy: 'own-rules',
      coversAmount: false,
    });
  });

  it('shows its leaf before an annex too', () => {
    const { finalScriptWitness = [] } = finalOf(ourLeaf.script, ourLeaf);
    const annexed = [...finalScriptWitness, Uint8Array.from([0x50, 1])];
    expect(inputFormOf({ finalScriptWitness: annexed }, ourLeaf.script, publicKey)).toEqual(
      ownRules
    );
  });

  it('is not known by a script that does not belong to the coin', () => {
    const inLeaf = finalOf(ourLeaf.script, ourLeaf);
    const inWitness = finalOf(policy.script, { witnessScript });
    expect(inputFormOf(inWitness, other.script, publicKey)).toBeNull();
    expect(inputFormOf(inLeaf, theirLeaf.script, publicKey)).toBeNull();
    expect(inputFormOf({ finalScriptWitness: [ours] }, ourLeaf.script, publicKey)).toBeNull();
  });

  it('is known by the scripts the request names as well', () => {
    const finalScriptWitness = [new Uint8Array(64), new Uint8Array(33)];
    expect(inputFormOf({ finalScriptWitness, witnessScript }, policy.script, publicKey)).toEqual(
      ownRules
    );
  });
});
