/* HACK -- Cat21: roundFeeRate for the rate shown. */
import { roundFeeRate } from 'ordpool-sdk/core';

/* HACK -- Cat21: the rate a person chose, below the fee it led to. */
export function chosenRateText(feeRate: number) {
  return `Chosen rate: ${roundFeeRate(feeRate)} sat/vB`;
}

export function formFeeRowValue(feeRate: number, isCustomFee?: boolean) {
  /* HACK -- Cat21: the rate at most two decimals, rounded half up (SDK
     `roundFeeRate`). Upstream:
  return `${isCustomFee ? '(Custom) ' : ''}${feeRate} sats/vB`;
  */
  return `${isCustomFee ? '(Custom) ' : ''}${roundFeeRate(feeRate)} sats/vB`;
}
