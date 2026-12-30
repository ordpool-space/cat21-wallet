import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

import { COIN_STANDINGS, type StandingAnswer } from '@shared/cat21/spent-outpoints';

import { coinOnNetworkCopy } from './coin-on-network';

export const coinStandingCopy = {
  spent:
    'This coin is used by a transaction that is still waiting for a block, so nothing was signed. Try again once it is confirmed.',
  spentInBlock: 'This coin has already been spent, so nothing was signed.',
  maybeSpent:
    'This coin may already be used by an earlier transaction, so nothing was signed. Try again in about 10 minutes.',
  /** Said with a box to tick, when nobody could tell whether a coin is spent. */
  notChecked: 'The wallet could not check which coins are already spent.',
  consent: 'I confirm although the wallet could not check which coins are already spent.',
};

/** What a window that showed nothing about its coins had approved. */
export const nothingSpent: StandingAnswer = { standing: 'free', unchecked: [] };

/** Why coins of this standing are not signed for, whatever the person says, or null. */
export function refusalOfSpent({ standing }: StandingAnswer): string | null {
  if (standing === 'spent-in-block') return coinStandingCopy.spentInBlock;
  return standing === 'spent' ? coinStandingCopy.spent : null;
}

/** Names the box for this very request and these very coins, so that a tick is for them only. */
export function tokenOfNotChecked(psbtHex: string, unchecked: string[]): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(['spent', psbtHex, unchecked]))));
}

/**
 * Why nothing is signed after Confirm, or null: a coin is spent by now, was signed for
 * since the window said what it knew, or cannot be checked and the person did not say
 * that this is fine.
 */
export function refusalAfterConfirm(now: StandingAnswer, approved: StandingAnswer): string | null {
  const spent = refusalOfSpent(now);
  if (spent) return spent;
  if (COIN_STANDINGS.indexOf(now.standing) < COIN_STANDINGS.indexOf(approved.standing))
    return coinStandingCopy.maybeSpent;
  const isAgreed = now.unchecked.every(outpoint => approved.unchecked.includes(outpoint));
  return isAgreed ? null : coinOnNetworkCopy.readFailedAfterConfirm;
}
