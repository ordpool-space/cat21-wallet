import { useMemo } from 'react';

import { bytesToHex } from '@noble/hashes/utils';
import type { Transaction } from '@scure/btc-signer';
import type { TransactionInput, TransactionOutput } from '@scure/btc-signer/psbt';

import { useContentsOfCoins } from '@app/features/plain-send-coins/psbt-signed-inputs-content';

import {
  inputsOnNetwork,
  isFeeKnownBy,
  mayReadAgain,
  refusalAfterRead,
  refusalOfAmounts,
} from '../coin-on-network';
import { refusalOfExistingSignatures } from '../existing-signature';
import { highFeeFrom, highFeeOf } from '../high-fee';
import { possibleTransactions } from '../possible-transactions';
import { coinsToCompare, planPsbtSigning, signingRequestOf } from '../psbt-signing-plan';
import type { ApprovedCoin, InputOnNetwork, ShownRequest } from '../psbt-signing.types';
import type { SpentCoins } from '../sent-amounts';
import { areCoinsFixedFor, signedAmounts, unsignedPositions, whoseCoins } from '../signed-amounts';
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
  /** What is known about other transactions over the coins. */
  standing: ReturnType<typeof useCoinStanding>;
  /** Why the request is not signed, or `null`. */
  refusal: string | null;
  /**
   * Whether the network contradicts a coin of the request, or nobody confirms one, so that the
   * request is refused and its amounts are only what the site says.
   */
  areAmountsUnproven: boolean;
  /** Whether another read of the coins may lift the refusal. */
  canReadAgain: boolean;
  fee: FeeKnowledge;
  /**
   * Reads every coin once more, until `wait` at the latest: whether the network has each one
   * the fee waits for, whether it has one now whose content or whose place before an asset
   * changes what the window says (what is on that coin is not read here), and the coins to
   * approve, with what it contradicts now.
   */
  readFeeNow(wait: AbortSignal): Promise<{
    isKnown: boolean;
    hasNewCoin: boolean;
    approvedCoins: ApprovedCoin[];
  }>;
  /** Every input with its coin as the network answered it; `null` until all are read. */
  networkInputs: InputOnNetwork[] | null;
  /** The coins of the request with what is known about each: what Confirm approves. */
  approvedCoins: ApprovedCoin[];
  /** Whose coins the transaction spends. */
  spentCoins: SpentCoins;
  /** The rate of a fast confirmation, read only for a fee that can be very high. */
  fastestRate: ReturnType<typeof useFastestFeeRate>;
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
    outputs,
    { segwit, taproot },
    descriptorIndexes
      ? { kind: 'descriptor', positions: descriptorIndexes, isOurs: isInDescriptor }
      : signingRequestOf(indexesToSign),
    allowedSighash
  );
  const compared = coinsToCompare(plan, inputs);
  const coins = useCoinsOnNetwork(compared);
  const read = plan.coins.flatMap(({ outpoint }) => {
    const coin = coins.coinOf(outpoint);
    return coin ? [{ outpoint, state: coin.state }] : [];
  });
  const networkInputs = inputsOnNetwork(plan, coins.coinOf);
  const standing = useCoinStanding({
    psbtHex,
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
    plan.refusal ??
    existingRefusal ??
    addresses.failure ??
    refusalOfCoins ??
    standing.refusal ??
    refusalOfAmounts(
      plan,
      outputs.map(({ amount = 0n }) => amount),
      coins.coinOf
    );
  const contents = useContentsOfCoins(
    [...plan.targets.map(({ position }) => position), ...unsigned].map(
      position => plan.coins[position].outpoint
    ),
    coins
  );
  const requestOutputs = outputs.map(({ amount = 0n, script }) => ({
    address: script ? addressOf(script) : null,
    amount,
    script: bytesToHex(script ?? new Uint8Array()),
  }));
  const amounts = signedAmounts({
    ...ofOurs,
    outputs: requestOutputs.map(({ address, amount }) => ({ address, amount })),
    carriedBy: outpoint => assetsCarried(contents.contentOf(outpoint)),
  });

  function isCoinProven(position: number): boolean {
    const { isProven, outpoint } = plan.coins[position];
    return isProven || coins.coinOf(outpoint)?.state === 'found';
  }
  const change = whatCanChange({
    psbtHex,
    plan,
    outputs: requestOutputs,
    unsigned: amounts.unsigned,
    proven: plan.coins.map((_, position) => isCoinProven(position)),
    wallet,
    contentOf: contents.contentOf,
  });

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
  const isAnyFeeSaid = unknownFee === null || unknownFee.named !== null;
  const possible =
    refusal === null && networkInputs !== null && isAnyFeeSaid
      ? possibleTransactions({
          tx,
          inputAmounts: plan.coins.map(({ amount }) => amount),
          outputAmounts: requestOutputs.map(({ amount }) => amount),
          signed: plan.targets,
          others: amounts.unsigned.map(({ position, signedFor }) => ({
            position,
            outputs: signedFor,
          })),
          isProven: isCoinProven,
        })
      : null;
  const fastestRate = useFastestFeeRate({
    enabled: !!possible?.highest.some(({ fee }) => fee >= highFeeFrom.sats),
  });
  const highFee =
    fastestRate.isReading && fastestRate.rate === null
      ? null
      : highFeeOf({
          psbtHex,
          possible,
          fastestRate: fastestRate.rate,
          isReading: fastestRate.isReading,
          isNamed: unknownFee !== null,
        });
  function feeKnowledge(): FeeKnowledge {
    if (refusal !== null) return 'none';
    if (networkInputs === null) return 'reading';
    return unknownFee === null ? 'known' : 'unknown';
  }
  const approvedCoins: ApprovedCoin[] = read.map(({ outpoint, state }) => ({
    outpoint,
    shown: state,
  }));
  /** Whether the window says something about this coin, or about assets whose way it decides. */
  function isCoinShown(outpoint: string): boolean {
    const position = plan.coins.findIndex(coin => coin.outpoint === outpoint);
    return (
      plan.targets.some(target => target.position === position) ||
      unsigned.includes(position) ||
      [...change.assets, ...change.info].some(coin => coin.position > position)
    );
  }
  async function readFeeNow(wait: AbortSignal) {
    const coinOf = await coins.readNow(wait);
    return {
      isKnown: isFeeKnownBy(plan.coins, coinOf),
      hasNewCoin: approvedCoins.some(
        ({ outpoint, shown }) =>
          shown !== 'found' && coinOf(outpoint)?.state === 'found' && isCoinShown(outpoint)
      ),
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
    areAmountsUnproven:
      refusalOfCoins !== null ||
      compared.some(({ outpoint }) => coins.coinOf(outpoint)?.state === 'mismatch'),
    canReadAgain: mayReadAgain(refusal) || (standing.canReadAgain && refusal === standing.refusal),
    standing,
    fee: feeKnowledge(),
    readFeeNow,
    networkInputs,
    approvedCoins,
    spentCoins: whoseCoins({ ...ofOurs, policyInputs: descriptorIndexes }),
    fastestRate,
    shown: {
      inputs: plan.targets.map(({ position, outpoint, amount, sighashType }) => ({
        position,
        outpoint,
        amount,
        sighashType,
      })),
      amounts,
      change,
      unknownFee,
      highFee,
    },
  };
}
