import { useCallback } from 'react';

import { Stack } from 'leather-styles/jsx';

// HACK -- Cat21: `BtcFeeType` names the options. Upstream:
// import type { BtcFeeType } from '@leather.io/models';
import { BtcFeeType } from '@leather.io/models';

import type { FeeChoice } from '@app/features/shown-fee/fee-choice';

// HACK -- Cat21: why no option is offered.
import { feeRatesUnknown } from '../bitcoin-custom-fee/custom-fee-rate';
import { FormError } from '../form-error';
import { LoadingSpinner } from '../loading-spinner';
import { FeesListError } from './components/fees-list-error';
import { FeesListItem } from './components/fees-list-item';

// HACK -- Cat21: the network's option behind each entry.
const optionOf: Record<BtcFeeType, 'low' | 'standard' | 'high'> = {
  [BtcFeeType.Low]: 'low',
  [BtcFeeType.Standard]: 'standard',
  [BtcFeeType.High]: 'high',
};

export interface FeesListItem {
  label: BtcFeeType;
  value: number;
  btcValue: string;
  time: string;
  fiatValue: string;
  feeRate: number;
}

export interface OnChooseFeeArgs {
  feeRate: number;
  feeValue: number;
  time: string;
  /* HACK -- Cat21: an option of the network or a typed rate. Upstream:
  isCustomFee?: boolean;
  */
  choice: FeeChoice;
}

interface BitcoinFeesListProps {
  // HACK -- Cat21: asking for the network's fee rates failed.
  areRatesUnknown: boolean;
  feesList: FeesListItem[];
  isLoading: boolean;
  onChooseFee({ feeRate, feeValue, time }: OnChooseFeeArgs): Promise<void>;
  onSetSelectedFeeType(value: BtcFeeType): void;
  onValidateBitcoinSpend(value: number): boolean;
  selectedFeeType: BtcFeeType | null;
}
export function BitcoinFeesList({
  areRatesUnknown,
  feesList,
  isLoading,
  onChooseFee,
  onSetSelectedFeeType,
  onValidateBitcoinSpend,
  selectedFeeType,
}: BitcoinFeesListProps) {
  const onSelectBtcFeeType = useCallback(
    /* HACK -- Cat21: the choice is the option. Upstream:
    async ({ feeRate, feeValue, time }: OnChooseFeeArgs, label: BtcFeeType) => {
    */
    async ({ feeRate, feeValue, time, choice }: OnChooseFeeArgs, label: BtcFeeType) => {
      onSetSelectedFeeType(label);
      const isValid = onValidateBitcoinSpend(feeValue);
      if (!isValid) return;
      await onChooseFee({ feeRate, feeValue, time, choice });
    },
    [onChooseFee, onSetSelectedFeeType, onValidateBitcoinSpend]
  );

  if (isLoading) return <LoadingSpinner />;
  // HACK -- Cat21: without the network's rates there is no option.
  if (areRatesUnknown) return <FormError text={feeRatesUnknown.options} />;
  if (!feesList.length) return <FeesListError />;

  return (
    <Stack gap="space.04" mt="space.02" width="100%">
      {feesList.map(({ label, value, btcValue, fiatValue, time, feeRate }) => (
        <FeesListItem
          arrivesIn={time}
          feeAmount={btcValue}
          feeFiatValue={fiatValue}
          feeRate={feeRate}
          feeType={label}
          key={label}
          isSelected={label === selectedFeeType}
          onClick={() =>
            onSelectBtcFeeType(
              { feeRate, feeValue: value, time, choice: { option: optionOf[label] } },
              label
            )
          }
        />
      ))}
    </Stack>
  );
}
