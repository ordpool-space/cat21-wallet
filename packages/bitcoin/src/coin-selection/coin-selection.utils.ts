import BigNumber from 'bignumber.js';
import validate, { AddressInfo, AddressType, getAddressInfo } from 'bitcoin-address-validation';

import { BTC_P2WPKH_DUST_AMOUNT } from '@leather.io/constants';
import { sumNumbers } from '@leather.io/utils';

import { BtcSizeFeeEstimator } from '../fees/btc-size-fee-estimator';
import { inferPaymentTypeFromAddress } from '../utils/bitcoin.utils';
import { createBitcoinAddress } from '../validation/bitcoin-address';
import { CoinSelectionRecipient } from './coin-selection';

export interface InputData {
  value: number;
  txid: string;
  address: string;
  // HACK -- Cat21: see `OwnedUtxo`.
  isFreedAgain?: boolean;
}

export function getUtxoTotal<T extends InputData>(utxos: T[]) {
  return sumNumbers(utxos.map(utxo => utxo.value));
}

interface CountInputsByScriptTypeResponse {
  p2wpkh: number;
  p2tr: number;
}
export function countInputsByScriptType<T extends InputData>(
  utxos: T[]
): CountInputsByScriptTypeResponse {
  return utxos.reduce(
    (acc, utxo) => {
      const paymentType = inferPaymentTypeFromAddress(createBitcoinAddress(utxo.address));
      return {
        ...acc,
        [paymentType]: acc[paymentType] + 1,
      };
    },
    { p2tr: 0, p2wpkh: 0 }
  );
}

/** HACK -- Cat21: the fee in whole sats for a size at a rate, rounded up; exact for a rate like 0.1. */
export function feeAtRate(vBytes: number, feeRate: number): number {
  return new BigNumber(vBytes).multipliedBy(feeRate).integerValue(BigNumber.ROUND_CEIL).toNumber();
}

/* HACK -- Cat21: `txVBytes` is the size a node counts, in whole vbytes. A node
   rounds a transaction's weight up to the next vbyte and compares the fee with
   the rate at that size, so every fee of a send is taken from it. */
export function getSizeInfo<T extends InputData>(payload: {
  utxos: T[];
  recipients: CoinSelectionRecipient[];
  isSendMax?: boolean;
}) {
  const { utxos, recipients, isSendMax } = payload;

  const validAddressesInfo = recipients
    .map(recipient => validate(recipient.address) && getAddressInfo(recipient.address))
    .filter(Boolean) as AddressInfo[];

  function getTxOutputsLengthByPaymentType() {
    return validAddressesInfo.reduce(
      (acc, { type }) => {
        acc[type] = (acc[type] || 0) + 1;
        return acc;
      },
      {} as Record<AddressType, number>
    );
  }

  const outputTypesCount = getTxOutputsLengthByPaymentType();

  // Add a change address if not sending max (defaults to p2wpkh)
  if (!isSendMax) {
    outputTypesCount[AddressType.p2wpkh] = (outputTypesCount[AddressType.p2wpkh] || 0) + 1;
  }

  // Prepare the output data map for consumption by the txSizer
  const outputsData = Object.entries(outputTypesCount).reduce(
    (acc, [type, count]) => {
      acc[type + '_output_count'] = count;
      return acc;
    },
    {} as Record<string, number>
  );

  const { p2wpkh, p2tr } = countInputsByScriptType(utxos);
  const txSizer = new BtcSizeFeeEstimator();

  /* HACK -- Cat21: Upstream:
  return txSizer.calcMixedInputTxSize({
  */
  const size = txSizer.calcMixedInputTxSize({
    p2wpkh_input_count: p2wpkh,
    p2tr_input_count: p2tr,
    ...outputsData,
  });
  /* A transaction with a witness has a byte per input for the item count of its
     witness, a quarter vbyte each. The estimate holds the length of the input
     count in their place. */
  const missingWitnessBytes = Math.max(utxos.length - txSizer.getSizeOfletInt(utxos.length), 0);
  return { ...size, txVBytes: Math.ceil(size.txVBytes + missingWitnessBytes / 4) };
}

interface GetSpendableAmountArgs<T> {
  utxos: T[];
  feeRate: number;
  recipients: CoinSelectionRecipient[];
  isSendMax?: boolean;
}
export function getSpendableAmount<T extends InputData>({
  utxos,
  feeRate,
  recipients,
  isSendMax,
}: GetSpendableAmountArgs<T>) {
  const balance = utxos.map(utxo => utxo.value).reduce((prevVal, curVal) => prevVal + curVal, 0);

  const size = getSizeInfo({
    utxos,
    recipients,
    isSendMax,
  });
  /* HACK -- Cat21: Upstream:
  const fee = Math.ceil(size.txVBytes * feeRate);
  */
  const fee = feeAtRate(size.txVBytes, feeRate);
  const bigNumberBalance = BigNumber(balance);
  return {
    spendableAmount: BigNumber.max(0, bigNumberBalance.minus(fee)),
    fee,
  };
}

/** HACK -- Cat21: the vbytes one more input adds, with the byte for the item count of its witness. */
function inputVBytes(utxo: InputData): number {
  const { P2TR_IN_SIZE, P2WPKH_IN_SIZE } = new BtcSizeFeeEstimator();
  const isTaproot = inferPaymentTypeFromAddress(createBitcoinAddress(utxo.address)) === 'p2tr';
  return (isTaproot ? P2TR_IN_SIZE : P2WPKH_IN_SIZE) + 1 / 4;
}

/* HACK -- Cat21: a coin is kept when it is worth more than the fee of its own
   input. Each coin is judged by itself: neither the other coins nor the
   recipients decide about it. Whether the kept coins together pay for a
   transaction is for the caller to check. Upstream:
// Check if the spendable amount drops when adding a utxo
*/
export function filterUneconomicalUtxos<T extends InputData>({
  utxos,
  feeRate,
}: {
  utxos: T[];
  feeRate: number;
  recipients: CoinSelectionRecipient[];
}) {
  /* HACK -- Cat21: Upstream:
  const { spendableAmount: fullSpendableAmount } = getSpendableAmount({
    utxos,
    feeRate,
    recipients,
  });
  */
  const filteredUtxos = utxos
    .filter(utxo => Number(utxo.value) >= BTC_P2WPKH_DUST_AMOUNT)
    .filter(utxo => new BigNumber(inputVBytes(utxo)).multipliedBy(feeRate).isLessThan(utxo.value));
  /* HACK -- Cat21: Upstream:
    .filter(utxo => {
      // Calculate spendableAmount without that utxo
      const { spendableAmount } = getSpendableAmount({
        utxos: utxos.filter(u => u.txid !== utxo.txid),
        feeRate,
        recipients,
      });
      // If fullSpendableAmount is greater, do not use utxo
      return spendableAmount.toNumber() < fullSpendableAmount.toNumber();
    });
  */
  return filteredUtxos;
}

/**
 * HACK -- Cat21: the smallest output a node relays to an address (`GetDustThreshold`
 * in Bitcoin Core's `src/policy/policy.cpp`, at 3 sat/vB): 294 sats for P2WPKH,
 * 330 for P2WSH and P2TR, 546 for P2PKH. P2SH (540 there) and an address of an
 * unknown kind count as 546.
 */
function smallestOutput(address: string): number {
  switch (validate(address) ? getAddressInfo(address).type : null) {
    case AddressType.p2wpkh:
      return BTC_P2WPKH_DUST_AMOUNT;
    case AddressType.p2wsh:
    case AddressType.p2tr:
      return 330;
    default:
      return 546;
  }
}

/** HACK -- Cat21: whether each recipient gets an output that a node relays. */
export function areOutputsRelayed(recipients: CoinSelectionRecipient[]): boolean {
  return recipients.every(({ address, amount }) =>
    amount.amount.isGreaterThanOrEqualTo(smallestOutput(address))
  );
}

/**
 * HACK -- Cat21: a transaction that sends everything, without change: its coins,
 * its size, its fee, and what is left for the recipients. `spendable` is null
 * when the coins together leave less than the smallest output for each recipient.
 * The maximum shown and the transaction signed both come from here.
 */
export function planSpendAll<T extends InputData>(args: {
  utxos: T[];
  feeRate: number;
  recipients: CoinSelectionRecipient[];
}) {
  const { feeRate, recipients } = args;
  const inputs = filterUneconomicalUtxos(args);
  const size = getSizeInfo({ utxos: inputs, recipients, isSendMax: true }).txVBytes;
  const fee = feeAtRate(size, feeRate);
  const left = getUtxoTotal(inputs).minus(fee);
  const needed = sumNumbers(recipients.map(({ address }) => smallestOutput(address)));
  return { inputs, size, fee, spendable: left.isLessThan(needed) ? null : left };
}
