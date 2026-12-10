import * as btc from '@scure/btc-signer';
import { describe, expect, it } from 'vitest';

import {
  assertReplacementKeepsLocktime,
  createLocktimePreservingReplacement,
  replacementInputSequence,
} from './cat21-rbf-replacement';

/**
 * The RBF invariants for a cat21-wallet fee bump (audit T4), against a fixture
 * with nLockTime 21: an unconfirmed CAT-21 mint, the case where the locktime is
 * the cat itself.
 */
const MINT_LOCKTIME = 21;
// cat21-wallet's own mint inputs signal RBF with 0xfffffffd.
const CAT21_WALLET_SEQUENCE = 0xfffffffd;

describe('createLocktimePreservingReplacement', () => {
  it('carries the original mint locktime 21, not the 0 a plain RBF uses', () => {
    expect(createLocktimePreservingReplacement(MINT_LOCKTIME).lockTime).toBe(MINT_LOCKTIME);
  });
});

/* Every replacement input takes sequence 0xfffffffd, whatever the original
   input had. It signals RBF (BIP125: <= 0xfffffffd), sets the BIP68 disable
   flag (bit 31; a sequence without it on a version-2 transaction is a relative
   lock), and stays below 0xffffffff, so nLockTime is enforced. */
describe('replacementInputSequence', () => {
  it('is 0xfffffffd for the wallet mint sequence 0xfffffffd, so it still signals RBF', () => {
    expect(replacementInputSequence()).toBe(CAT21_WALLET_SEQUENCE);
  });

  it('stays below the final 0xffffffff and within the BIP125 signalling range', () => {
    expect(replacementInputSequence()).toBeLessThan(0xffffffff);
    expect(replacementInputSequence()).toBeLessThanOrEqual(0xfffffffd);
  });

  it('carries the BIP68 disable flag, so no relative lock applies', () => {
    // BIP68: bit 31 set disables the relative lock-time meaning of the sequence.
    expect(replacementInputSequence() & 0x80000000).not.toBe(0);
  });
});

describe('assertReplacementKeepsLocktime', () => {
  it('passes a replacement that keeps locktime 21', () => {
    const replacement = createLocktimePreservingReplacement(MINT_LOCKTIME);
    expect(() => assertReplacementKeepsLocktime(replacement, MINT_LOCKTIME)).not.toThrow();
  });

  it('refuses a replacement that dropped the locktime to 0', () => {
    const plainRbf = new btc.Transaction({ lockTime: 0 });
    expect(() => assertReplacementKeepsLocktime(plainRbf, MINT_LOCKTIME)).toThrow(
      /does not match original 21/
    );
  });
});
