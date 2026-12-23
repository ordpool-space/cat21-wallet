import { SigHash } from '@scure/btc-signer';

import {
  type PlacedAsset,
  type ScopedInput,
  isLandingCertain,
  isOutputFixed,
  signatureScopeOf,
} from './signature-scope';

function scopeOf(type: number) {
  const scope = signatureScopeOf(type);
  if (!scope) throw new Error(`No scope for type ${type}`);
  return scope;
}
function signedWith(type: number, position: number): ScopedInput {
  return { position, scope: scopeOf(type) };
}
const { ALL, ALL_ANYONECANPAY, DEFAULT, SINGLE, SINGLE_ANYONECANPAY } = SigHash;

describe('the scope of a signature', () => {
  it('is known for every type that fixes an output, and for no other', () => {
    const known = Array.from({ length: 256 }, (_, type) => type).filter(signatureScopeOf);
    expect(known).toEqual([DEFAULT, ALL, SINGLE, ALL_ANYONECANPAY, SINGLE_ANYONECANPAY]);
    expect(signatureScopeOf(undefined)).toEqual({ inputs: 'every', outputs: 'every' });
  });

  it.each<[string, number, number, number[]]>([
    ['every output for ALL', ALL, 0, [0, 1, 2]],
    ['every output for ALL with ANYONECANPAY', ALL_ANYONECANPAY, 1, [0, 1, 2]],
    ['its own output for SINGLE', SINGLE, 1, [1]],
    ['its own output for SINGLE with ANYONECANPAY', SINGLE_ANYONECANPAY, 2, [2]],
  ])('fixes %s', (_, type, position, fixed) => {
    const signed = signedWith(type, position);
    expect([0, 1, 2].filter(vout => isOutputFixed(signed, vout))).toEqual(fixed);
  });
});

describe('the landing of an asset', () => {
  const inputAmounts = [1_000n, 1_000n, 1_000n].map(amount => ({ amount, isKnown: true }));
  const outputAmounts = [1_500n, 1_000n, 100n];
  function sat(offset: bigint | null): PlacedAsset {
    return { kind: 'sat', offset };
  }
  const rune: PlacedAsset = { kind: 'rune' };
  const unknown: PlacedAsset = { kind: 'unknown' };

  it.each<[string, number, number, PlacedAsset, boolean]>([
    ['ALL, a sat', ALL, 1, sat(999n), true],
    ['DEFAULT, a rune', DEFAULT, 2, rune, true],
    ['ALL, unknown content', ALL, 0, unknown, true],
    ['ALL with ANYONECANPAY, first input', ALL_ANYONECANPAY, 0, sat(0n), false],
    ['ALL with ANYONECANPAY, a rune', ALL_ANYONECANPAY, 0, rune, false],
    ['SINGLE, first input, inside its output', SINGLE, 0, sat(0n), true],
    ['SINGLE, first input, no known sat', SINGLE, 0, sat(null), true],
    ['SINGLE, first input, a rune', SINGLE, 0, rune, false],
    ['SINGLE, first input, unknown content', SINGLE, 0, unknown, false],
    ['SINGLE, second input', SINGLE, 1, sat(0n), false],
    ['SINGLE, third input', SINGLE, 2, sat(499n), false],
    ['SINGLE with ANYONECANPAY, first input', SINGLE_ANYONECANPAY, 0, sat(0n), false],
  ])('%s', (_, type, position, asset, isCertain) => {
    const signed = signedWith(type, position);
    expect(isLandingCertain({ signed, asset, inputAmounts, outputAmounts })).toBe(isCertain);
  });

  it('is open when a coin is larger than the only fixed output', () => {
    const args = { signed: signedWith(SINGLE, 0), inputAmounts, outputAmounts: [999n] };
    expect(isLandingCertain({ ...args, asset: sat(998n) })).toBe(true);
    expect(isLandingCertain({ ...args, asset: sat(999n) })).toBe(false);
    expect(isLandingCertain({ ...args, asset: sat(null) })).toBe(false);
  });

  it('is open for a sat when the amount of an input before it is not known', () => {
    const args = { signed: signedWith(ALL, 1), outputAmounts };
    function knownExcept(position: number) {
      return inputAmounts.map((input, at) => ({ ...input, isKnown: at !== position }));
    }
    for (const asset of [sat(0n), sat(null), unknown]) {
      expect(isLandingCertain({ ...args, asset, inputAmounts: knownExcept(0) })).toBe(false);
      expect(isLandingCertain({ ...args, asset, inputAmounts: knownExcept(2) })).toBe(true);
    }
    expect(isLandingCertain({ ...args, asset: rune, inputAmounts: knownExcept(0) })).toBe(true);
  });
});
