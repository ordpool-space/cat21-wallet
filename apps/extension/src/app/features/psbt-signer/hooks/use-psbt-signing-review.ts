import { useMemo } from 'react';

import type { Transaction } from '@scure/btc-signer';
import type { TransactionInput, TransactionOutput } from '@scure/btc-signer/psbt';
import { compareBytes } from '@scure/btc-signer/utils';

import { ecdsaPublicKeyToSchnorr } from '@leather.io/bitcoin';

import { useContentsOfCoins } from '@app/features/plain-send-coins/psbt-signed-inputs-content';

import { inputsOnNetwork, isFeeKnownBy, mayReadAgain, refusalAfterRead } from '../coin-on-network';
import { refusalOfExistingSignatures } from '../existing-signature';
import { highFeeFrom, highFeeOf, timesFastest } from '../high-fee';
import { planPsbtSigning, signingRequestOf } from '../psbt-signing-plan';
import type { ApprovedCoin, InputOnNetwork, ShownRequest } from '../psbt-signing.types';
import { areCoinsFixedFor, signedAmounts, unsignedPositions } from '../signed-amounts';
import { leastVsize } from '../transaction-size';
import { txidBeforeSigning } from '../transaction-to-note';
import { unknownFeeOf } from '../unknown-fee';
import { assetsCarried, whatCanChange } from '../what-can-change';
import { useAddressOfScript } from './use-address-of-script';
import { useCoinStanding } from './use-coin-standing';
import { type CoinsOnNetwork, useCoinsOnNetwork } from './use-coins-on-network';
import { useFastestFeeRate } from './use-fastest-fee-rate';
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
  /** Whether the wallet sends the transaction, and not the site. */
  willBroadcast: boolean;
}

/**
 * What the dialog can say about the fee: its amount, only when every coin the
 * transaction spends is known; that it is not checked (`shown.unknownFee`); or
 * nothing (`none`), in a request that is refused.
 */
type FeeKnowledge = 'reading' | 'known' | 'unknown' | 'none';

interface PsbtSigningReview {
  /** Positions of the inputs whose scripts contain one of the wallet's keys, or that are ours. */
  ownInputs: number[];
  /** Whether the wallet still works out its own addresses. */
  isReadingAddresses: boolean;
  coins: CoinsOnNetwork;
  /** What this wallet did with the coins before. */
  standing: ReturnType<typeof useCoinStanding>;
  /** Why the request is not signed, or `null`. */
  refusal: string | null;
  /** Whether another read of the coins may lift the refusal. */
  canReadAgain: boolean;
  fee: FeeKnowledge;
  /**
   * Reads every coin once more, until `wait` at the latest: whether the network has each one
   * the fee waits for, and the coins to approve, with what it contradicts now.
   */
  readFeeNow(wait: AbortSignal): Promise<{ isKnown: boolean; approvedCoins: ApprovedCoin[] }>;
  /** Every input with its coin as the network answered it; `null` until all are read. */
  networkInputs: InputOnNetwork[] | null;
  /** The coins of the request with what is known about each: what Confirm approves. */
  approvedCoins: ApprovedCoin[];
  /** The rate of a fast confirmation, read only for a fee that can be very high. */
  fastestRate: ReturnType<typeof useFastestFeeRate>;
  /** How many times that rate the fee is, or `null` without one. */
  timesFastestRate: number | null;
  /** What the dialog shows of the plan; the rest comes from the parts that show it. */
  shown: Omit<ShownRequest, 'contents' | 'fastestRate' | 'ticked'>;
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
  willBroadcast,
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
  const standing = useCoinStanding({
    outpoints: plan.targets.map(({ outpoint }) => outpoint),
    txid: txidBeforeSigning(tx),
    willBroadcast,
  });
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
  const addressOf = useAddressOfScript();
  const { home, keys, own } = addresses;
  const wallet = { home, keys, own };
  const ofOurs = { plan, inputs, wallet, addressOf };
  const unsigned = unsignedPositions(ofOurs);
  const areCoinsFixed = areCoinsFixedFor(ofOurs, outputs.length);
  const refusalOfCoins = refusalAfterRead({ ...plan, areCoinsFixed }, coins.coinOf, network);
  const refusal =
    plan.refusal ?? existingRefusal ?? addresses.failure ?? refusalOfCoins ?? standing.refusal;
  const contents = useContentsOfCoins(
    [...plan.targets.map(({ position }) => position), ...unsigned].map(
      position => plan.coins[position].outpoint
    ),
    coins
  );
  const requestOutputs = outputs.map(({ amount = 0n, script }) => ({
    address: script ? addressOf(script) : null,
    amount,
  }));

  const unknownFee =
    refusal === null && networkInputs !== null
      ? unknownFeeOf({
          psbtHex,
          plan,
          networkInputs,
          outputAmounts: requestOutputs.map(output => output.amount),
          unsigned,
        })
      : null;
  /** Whether our key signs a taproot coin through a leaf only: it is not the coin's internal key. */
  function isSignedByLeaf(position: number): boolean {
    const target = plan.targets.find(signed => signed.position === position);
    const { tapInternalKey } = inputs[position];
    if (!target || !tapInternalKey) return false;
    const publicKey = { segwit, taproot }[target.key];
    return compareBytes(tapInternalKey, ecdsaPublicKeyToSchnorr(publicKey)) !== 0;
  }
  function feeLeft(): bigint | null {
    if (refusal !== null || networkInputs === null) return null;
    if (unknownFee !== null) return unknownFee.named;
    const spent = plan.coins.reduce((total, { amount }) => total + amount, 0n);
    return spent - requestOutputs.reduce((total, { amount }) => total + amount, 0n);
  }
  const fee = feeLeft();
  const fastestRate = useFastestFeeRate({ enabled: fee !== null && fee >= highFeeFrom.sats });
  const paidFee =
    fee === null || fastestRate.isReading
      ? null
      : {
          fee,
          vsize: leastVsize(tx, isSignedByLeaf),
          fastestRate: fastestRate.rate,
        };
  function feeKnowledge(): FeeKnowledge {
    if (refusal !== null) return 'none';
    if (networkInputs === null) return 'reading';
    return unknownFee === null ? 'known' : 'unknown';
  }
  const approvedCoins: ApprovedCoin[] = read.map(({ outpoint, state }) => ({
    outpoint,
    shown: state,
  }));
  async function readFeeNow(wait: AbortSignal) {
    const coinOf = await coins.readNow(wait);
    return {
      isKnown: isFeeKnownBy(plan.coins, coinOf),
      approvedCoins: approvedCoins.map(coin =>
        coinOf(coin.outpoint)?.state === 'mismatch' ? { ...coin, shown: 'mismatch' as const } : coin
      ),
    };
  }

  return {
    ownInputs: [...new Set([...plan.ownInputs, ...unsigned])],
    isReadingAddresses: addresses.isReading,
    coins,
    refusal,
    canReadAgain: mayReadAgain(refusal) || (standing.canReadAgain && refusal === standing.refusal),
    standing,
    fee: feeKnowledge(),
    readFeeNow,
    networkInputs,
    approvedCoins,
    fastestRate,
    timesFastestRate: paidFee && timesFastest(paidFee),
    shown: {
      inputs: plan.targets.map(({ position, outpoint, amount, sighashType }) => ({
        position,
        outpoint,
        amount,
        sighashType,
      })),
      amounts: signedAmounts({
        ...ofOurs,
        outputs: requestOutputs,
        carriedBy: outpoint => assetsCarried(contents.contentOf(outpoint)),
      }),
      change: whatCanChange({
        psbtHex,
        plan,
        outputs: requestOutputs,
        ownAddresses,
        contentOf: contents.contentOf,
      }),
      unknownFee,
      highFee: paidFee && highFeeOf(psbtHex, paidFee),
    },
  };
}
