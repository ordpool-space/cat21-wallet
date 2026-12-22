import type { TransactionInput } from '@scure/btc-signer/psbt';

import { refusalFor } from '../coin-on-network';
import { planPsbtSigning, signingRequestOf } from '../psbt-signing-plan';
import type { ApprovedCoin } from '../psbt-signing.types';
import { type CoinsOnNetwork, useCoinsOnNetwork } from './use-coins-on-network';
import { useOwnPublicKeys } from './use-own-public-keys';
import { useSigningNetwork } from './use-signing-network';

interface UsePsbtSigningReviewArgs {
  inputs: TransactionInput[];
  indexesToSign: number[] | undefined;
  /** The inputs the request's descriptor locks; `undefined` without a descriptor. */
  descriptorIndexes: number[] | undefined;
}

interface PsbtSigningReview {
  /** Positions of the inputs whose scripts contain one of the wallet's keys. */
  ownInputs: number[];
  coins: CoinsOnNetwork;
  /** Why the request is not signed, or `null`. */
  refusal: string | null;
  /** The coins on screen with what is said about each: what Confirm approves. */
  approvedCoins: ApprovedCoin[];
}

/**
 * What the dialog says before Confirm, from the same plan and the same network
 * read the signer runs again after it.
 */
export function usePsbtSigningReview({
  inputs,
  indexesToSign,
  descriptorIndexes,
}: UsePsbtSigningReviewArgs): PsbtSigningReview {
  const network = useSigningNetwork();
  const plan = planPsbtSigning(
    inputs,
    useOwnPublicKeys(),
    descriptorIndexes
      ? { kind: 'descriptor', positions: descriptorIndexes }
      : signingRequestOf(indexesToSign)
  );
  const coins = useCoinsOnNetwork(plan.targets);
  const read = plan.targets.flatMap(({ outpoint }) => {
    const coin = coins.coinOf(outpoint);
    return coin ? [{ outpoint, coin }] : [];
  });
  const refusals = read.flatMap(({ coin }) => refusalFor(coin, network) ?? []);
  return {
    ownInputs: plan.ownInputs,
    coins,
    refusal: plan.refusal ?? refusals.at(0) ?? null,
    approvedCoins: read.map(({ outpoint, coin }) => ({ outpoint, shown: coin.state })),
  };
}
