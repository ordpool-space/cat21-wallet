import type { TransactionInput } from '@scure/btc-signer/psbt';

import { refusalAfterRead } from '../coin-on-network';
import { planPsbtSigning, signingRequestOf } from '../psbt-signing-plan';
import type { ApprovedCoin } from '../psbt-signing.types';
import { type CoinsOnNetwork, useCoinsOnNetwork } from './use-coins-on-network';
import { useOwnPublicKeys } from './use-own-public-keys';
import { useSigningNetwork } from './use-signing-network';

interface UsePsbtSigningReviewArgs {
  inputs: TransactionInput[];
  allowedSighash: number[] | undefined;
  indexesToSign: number[] | undefined;
  /** The inputs the request's descriptor locks; `undefined` without a descriptor. */
  descriptorIndexes: number[] | undefined;
}

/**
 * What the dialog can say about the fee: its amount, only when every coin the
 * transaction spends is known; that a coin is unknown; or nothing (`none`), in
 * a request that is refused.
 */
export type FeeKnowledge = 'reading' | 'known' | 'coin-unknown' | 'none';

interface PsbtSigningReview {
  /** Positions of the inputs whose scripts contain one of the wallet's keys. */
  ownInputs: number[];
  coins: CoinsOnNetwork;
  /** Why the request is not signed, or `null`. */
  refusal: string | null;
  /** Whether a coin could not be read, so that reading again may help. */
  canReadAgain: boolean;
  fee: FeeKnowledge;
  /** The coins of the request with what is known about each: what Confirm approves. */
  approvedCoins: ApprovedCoin[];
}

/**
 * What the dialog says before Confirm, from the same plan and the same network
 * read the signer runs again after it.
 */
export function usePsbtSigningReview({
  inputs,
  allowedSighash,
  indexesToSign,
  descriptorIndexes,
}: UsePsbtSigningReviewArgs): PsbtSigningReview {
  const network = useSigningNetwork();
  const plan = planPsbtSigning(
    inputs,
    useOwnPublicKeys(),
    descriptorIndexes
      ? { kind: 'descriptor', positions: descriptorIndexes }
      : signingRequestOf(indexesToSign),
    allowedSighash
  );
  const coins = useCoinsOnNetwork(plan.coins);
  const read = plan.coins.flatMap(({ outpoint, isProven }) => {
    const coin = coins.coinOf(outpoint);
    return coin ? [{ outpoint, isProven, state: coin.state }] : [];
  });
  const refusal = plan.refusal ?? refusalAfterRead(plan, coins.coinOf, network);

  function feeKnowledge(): FeeKnowledge {
    if (refusal !== null) return 'none';
    if (coins.isReading) return 'reading';
    return read.every(({ state, isProven }) => state === 'found' || isProven)
      ? 'known'
      : 'coin-unknown';
  }

  return {
    ownInputs: plan.ownInputs,
    coins,
    refusal,
    canReadAgain: read.some(({ state }) => state === 'read-failed'),
    fee: feeKnowledge(),
    approvedCoins: read.map(({ outpoint, state }) => ({ outpoint, shown: state })),
  };
}
