import type { TransactionInput } from '@scure/btc-signer/psbt';

import { coinOnNetworkCopy, inputsOnNetwork, refusalAfterRead } from '../coin-on-network';
import { planPsbtSigning, signingRequestOf } from '../psbt-signing-plan';
import type { ApprovedCoin, InputOnNetwork } from '../psbt-signing.types';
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
type FeeKnowledge = 'reading' | 'known' | 'coin-unknown' | 'none';

interface PsbtSigningReview {
  /** Positions of the inputs whose scripts contain one of the wallet's keys. */
  ownInputs: number[];
  coins: CoinsOnNetwork;
  /** Why the request is not signed, or `null`. */
  refusal: string | null;
  /** Whether a failed read is all that refuses the request, so that reading again may help. */
  canReadAgain: boolean;
  fee: FeeKnowledge;
  /** Every input with its coin as the network answered it; `null` until all are read. */
  networkInputs: InputOnNetwork[] | null;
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
  const read = plan.coins.flatMap(({ outpoint }) => {
    const coin = coins.coinOf(outpoint);
    return coin ? [{ outpoint, state: coin.state }] : [];
  });
  const networkInputs = inputsOnNetwork(plan, coins.coinOf);
  const refusal = plan.refusal ?? refusalAfterRead(plan, coins.coinOf, network);

  function feeKnowledge(): FeeKnowledge {
    if (refusal !== null) return 'none';
    if (networkInputs === null) return 'reading';
    return networkInputs.every(
      ({ coin, index }) => coin !== 'unknown' || plan.coins[index].isProven
    )
      ? 'known'
      : 'coin-unknown';
  }

  return {
    ownInputs: plan.ownInputs,
    coins,
    refusal,
    canReadAgain: refusal === coinOnNetworkCopy.readFailed,
    fee: feeKnowledge(),
    networkInputs,
    approvedCoins: read.map(({ outpoint, state }) => ({ outpoint, shown: state })),
  };
}
