import { useMemo } from 'react';

import type { Transaction } from '@scure/btc-signer';
import type { TransactionInput, TransactionOutput } from '@scure/btc-signer/psbt';

import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { useSignedInputContents } from '@app/features/plain-send-coins/use-plain-send-coins';

import { coinOnNetworkCopy, inputsOnNetwork, refusalAfterRead } from '../coin-on-network';
import { refusalOfExistingSignatures } from '../existing-signature';
import { planPsbtSigning, signingRequestOf } from '../psbt-signing-plan';
import type { ApprovedCoin, InputOnNetwork, ShownRequest } from '../psbt-signing.types';
import { isEveryAmountFixed } from '../signature-scope';
import { signedAmounts, unsignedPositions } from '../signed-amounts';
import { assetsCarried, whatCanChange } from '../what-can-change';
import { useAddressOfScript } from './use-address-of-script';
import { type CoinsOnNetwork, useCoinsOnNetwork } from './use-coins-on-network';
import { useOwnPublicKeys } from './use-own-public-keys';
import { useSigningNetwork } from './use-signing-network';
import { useWalletAddresses } from './use-wallet-addresses';

interface UsePsbtSigningReviewArgs {
  psbtHex: string;
  tx: Transaction;
  inputs: TransactionInput[];
  outputs: TransactionOutput[];
  /** The account's payment and ordinals address. */
  ownAddresses: readonly string[];
  allowedSighash: number[] | undefined;
  indexesToSign: number[] | undefined;
  /** The inputs the request's descriptor locks; `undefined` without a descriptor. */
  descriptorIndexes: number[] | undefined;
  /** Whether the request's descriptor names our payment key. */
  isInDescriptor: boolean;
}

/**
 * What the dialog can say about the fee: its amount, only when every coin the
 * transaction spends is known; that a coin is unknown; or nothing (`none`), in
 * a request that is refused.
 */
type FeeKnowledge = 'reading' | 'known' | 'coin-unknown' | 'none';

interface PsbtSigningReview {
  /** Positions of the inputs whose scripts contain one of the wallet's keys, or that are ours. */
  ownInputs: number[];
  /** Whether the wallet still works out its own addresses. */
  isReadingAddresses: boolean;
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
  /** Positions of the inputs whose amount only the request says. */
  unknownAmounts: number[];
  /** What the dialog shows of the plan; the coins with their contents come from the part that shows them. */
  shown: Omit<ShownRequest, 'contents'>;
}

/**
 * What the dialog says before Confirm, from the same plan and the same network
 * read the signer runs again after it.
 */
export function usePsbtSigningReview({
  psbtHex,
  tx,
  inputs,
  outputs,
  ownAddresses,
  allowedSighash,
  indexesToSign,
  descriptorIndexes,
  isInDescriptor,
}: UsePsbtSigningReviewArgs): PsbtSigningReview {
  const network = useSigningNetwork();
  const { segwit, taproot } = useOwnPublicKeys();
  const plan = planPsbtSigning(
    inputs,
    outputs.length,
    { segwit, taproot },
    descriptorIndexes
      ? { kind: 'descriptor', positions: descriptorIndexes, isOurs: isInDescriptor }
      : signingRequestOf(indexesToSign),
    allowedSighash
  );
  const coins = useCoinsOnNetwork(plan.coins);
  const read = plan.coins.flatMap(({ outpoint }) => {
    const coin = coins.coinOf(outpoint);
    return coin ? [{ outpoint, state: coin.state }] : [];
  });
  const networkInputs = inputsOnNetwork(plan, coins.coinOf);
  const isDescriptor = descriptorIndexes !== undefined;
  const signedBefore = plan.signedBefore.join();
  // The inputs a descriptor locks get their script from it, so the signer checks those later.
  const existingRefusal = useMemo(
    () =>
      isDescriptor || !signedBefore
        ? null
        : refusalOfExistingSignatures(tx, signedBefore.split(',').map(Number), { segwit, taproot }),
    [isDescriptor, segwit, signedBefore, taproot, tx]
  );
  const addresses = useWalletAddresses(ownAddresses);
  const refusal =
    plan.refusal ??
    existingRefusal ??
    addresses.failure ??
    refusalAfterRead(plan, coins.coinOf, network);

  const addressOf = useAddressOfScript();
  const wallet = { own: addresses.own, home: addresses.home };
  const unsigned = unsignedPositions({ plan, wallet, addressOf });
  const contents = useSignedInputContents(
    [...plan.targets.map(({ position }) => position), ...unsigned].map(
      position => plan.coins[position].outpoint
    )
  );
  const requestOutputs = outputs.map(({ amount = 0n, script }) => ({
    address: script ? addressOf(script) : null,
    amount,
  }));

  function feeKnowledge(): FeeKnowledge {
    if (refusal !== null) return 'none';
    if (networkInputs === null) return 'reading';
    return networkInputs.every(
      ({ coin, index }) => coin !== 'unknown' || plan.coins[index].isProven
    )
      ? 'known'
      : 'coin-unknown';
  }

  function isAmountKnown(position: number): boolean {
    const { isProven, outpoint } = plan.coins[position];
    // While the coins are read, Confirm is off.
    return isProven || coins.coinOf(outpoint)?.state !== 'not-found';
  }
  function isSigned(position: number): boolean {
    return plan.targets.some(target => target.position === position);
  }
  const isEveryAmountCertain = plan.targets.length > 0 && plan.targets.every(isEveryAmountFixed);

  return {
    ownInputs: [...new Set([...plan.ownInputs, ...unsigned])],
    isReadingAddresses: addresses.isReading,
    coins,
    refusal,
    canReadAgain: refusal === coinOnNetworkCopy.readFailed,
    fee: feeKnowledge(),
    networkInputs,
    approvedCoins: read.map(({ outpoint, state }) => ({ outpoint, shown: state })),
    unknownAmounts: plan.coins.flatMap((_, position) =>
      isSigned(position) || isAmountKnown(position) || isEveryAmountCertain ? [] : [position]
    ),
    shown: {
      inputs: plan.targets.map(({ position, outpoint, amount, sighashType }) => ({
        position,
        outpoint,
        amount,
        sighashType,
      })),
      amounts: signedAmounts({
        plan,
        outputs: requestOutputs,
        wallet,
        addressOf,
        carriedBy: outpoint => assetsCarried(contents.contentOf(outpoint)),
        isAmountKnown,
      }),
      change: whatCanChange({
        psbtHex,
        plan,
        outputs: requestOutputs,
        ownAddresses,
        contentOf: contents.contentOf,
        isAmountKnown,
        formatAmount: amount => formatCurrency(createMoney(Number(amount), 'BTC')),
      }),
    },
  };
}
