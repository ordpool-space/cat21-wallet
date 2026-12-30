import BigNumber from 'bignumber.js';
import { validate } from 'bitcoin-address-validation';

import { BTC_P2WPKH_DUST_AMOUNT } from '@leather.io/constants';
import { Money } from '@leather.io/models';
import { createMoney, sumMoney } from '@leather.io/utils';

import { BitcoinError } from '../validation/bitcoin-error';
import {
  type InputData,
  areOutputsRelayed,
  feeAtRate,
  filterUneconomicalUtxos,
  getSizeInfo,
  getUtxoTotal,
  planSpendAll,
} from './coin-selection.utils';

export interface CoinSelectionOutput {
  value: bigint;
  address?: string;
}

export interface CoinSelectionRecipient {
  address: string;
  amount: Money;
}

export interface DetermineUtxosForSpendArgs<T> {
  feeRate: number;
  recipients: CoinSelectionRecipient[];
  utxos: T[];
}
export function determineUtxosForSpendAll<T extends InputData>({
  feeRate,
  recipients,
  utxos,
}: DetermineUtxosForSpendArgs<T>) {
  recipients.forEach(recipient => {
    if (!validate(recipient.address)) throw new BitcoinError('InvalidAddress');
  });
  /* HACK -- Cat21: the kept coins together pay the fee and an output for each
     recipient that a node relays, or nothing is built. Upstream:
  const filteredUtxos = filterUneconomicalUtxos({ utxos, feeRate, recipients });

  if (!filteredUtxos.length) throw new BitcoinError('InsufficientFunds');

  const sizeInfo = getSizeInfo({
    utxos: filteredUtxos,
    isSendMax: true,
    recipients,
  });
  */
  const { inputs, size, fee, spendable } = planSpendAll({ utxos, feeRate, recipients });
  if (!spendable || !areOutputsRelayed(recipients)) throw new BitcoinError('InsufficientFunds');

  // Fee has already been deducted from the amount with send all
  const outputs = recipients.map(({ address, amount }) => ({
    value: BigInt(amount.amount.toNumber()),
    address,
  }));

  /* HACK -- Cat21: Upstream:
  const fee = Math.ceil(sizeInfo.txVBytes * feeRate);
  */

  return {
    /* HACK -- Cat21: Upstream:
    inputs: filteredUtxos,
    */
    inputs,
    outputs,
    /* HACK -- Cat21: Upstream:
    size: sizeInfo.txVBytes,
    */
    size,
    fee: createMoney(new BigNumber(fee), 'BTC'),
    // HACK -- Cat21: sending everything leaves no change.
    droppedChange: createMoney(0, 'BTC'),
  };
}

export function determineUtxosForSpend<T extends InputData>({
  feeRate,
  recipients,
  utxos,
}: DetermineUtxosForSpendArgs<T>) {
  recipients.forEach(recipient => {
    if (!validate(recipient.address)) throw new BitcoinError('InvalidAddress');
  });
  const filteredUtxos = filterUneconomicalUtxos({
    /* HACK -- Cat21: a coin that came free again pays last. Upstream:
    utxos: utxos.sort((a, b) => b.value - a.value),
    */
    utxos: utxos.sort(
      (a, b) =>
        Number(a.isFreedAgain ?? false) - Number(b.isFreedAgain ?? false) || b.value - a.value
    ),
    feeRate,
    recipients,
  });
  if (!filteredUtxos.length) throw new BitcoinError('InsufficientFunds');

  const amount = sumMoney(recipients.map(recipient => recipient.amount));

  // Prepopulate with first utxo, at least one is needed
  const neededUtxos: T[] = [filteredUtxos[0]];

  function estimateTransactionSize() {
    return getSizeInfo({
      utxos: neededUtxos,
      recipients,
    });
  }

  function hasSufficientUtxosForTx() {
    const txEstimation = estimateTransactionSize();
    /* HACK -- Cat21: the coins cover the fee that is paid. Upstream:
    const neededAmount = new BigNumber(txEstimation.txVBytes * feeRate).plus(amount.amount);
    */
    const neededAmount = amount.amount.plus(feeAtRate(txEstimation.txVBytes, feeRate));
    return getUtxoTotal(neededUtxos).isGreaterThanOrEqualTo(neededAmount);
  }

  function getRemainingUnspentUtxos() {
    return filteredUtxos.filter(utxo => !neededUtxos.includes(utxo));
  }

  while (!hasSufficientUtxosForTx()) {
    const [nextUtxo] = getRemainingUnspentUtxos();
    if (!nextUtxo) throw new BitcoinError('InsufficientFunds');
    neededUtxos.push(nextUtxo);
  }

  /* HACK -- Cat21: Upstream:
  const fee = Math.ceil(
    new BigNumber(estimateTransactionSize().txVBytes).multipliedBy(feeRate).toNumber()
  );
  */
  const fee = feeAtRate(estimateTransactionSize().txVBytes, feeRate);

  const changeAmount =
    BigInt(getUtxoTotal(neededUtxos).toString()) - BigInt(amount.amount.toNumber()) - BigInt(fee);

  /* HACK -- Cat21: Bitcoin Core counts an output as dust when its value is
     below the threshold (`IsDust`: value < GetDustThreshold); 294 sats is the
     P2WPKH threshold, so change of exactly 294 sats is kept. Upstream:
    changeAmount > BTC_P2WPKH_DUST_AMOUNT
  */
  const changeUtxos: CoinSelectionOutput[] =
    changeAmount >= BTC_P2WPKH_DUST_AMOUNT
      ? [
          {
            value: changeAmount,
          },
        ]
      : [];

  const outputs: CoinSelectionOutput[] = [
    ...recipients.map(({ address, amount }) => ({
      value: BigInt(amount.amount.toNumber()),
      address,
    })),
    ...changeUtxos,
  ];

  /* HACK -- Cat21: the fee is what the inputs leave over. Change below the dust
     threshold becomes no output, so it is part of the fee. */
  const paidFee = getUtxoTotal(neededUtxos).minus(
    outputs.reduce((total, output) => total + output.value, 0n).toString()
  );

  return {
    filteredUtxos,
    inputs: neededUtxos,
    outputs,
    size: estimateTransactionSize().txVBytes,
    /* HACK -- Cat21: Upstream:
    fee: createMoney(new BigNumber(fee), 'BTC'),
    */
    fee: createMoney(paidFee, 'BTC'),
    // HACK -- Cat21: the part of the fee that is change too small to be an output.
    droppedChange: createMoney(changeUtxos.length ? 0 : Number(changeAmount), 'BTC'),
    ...estimateTransactionSize(),
  };
}
