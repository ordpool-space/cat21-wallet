import { useCallback } from 'react';

import { Stack } from 'leather-styles/jsx';

import type { BtcFeeType } from '@leather.io/models';

// HACK -- Cat21: why no option is offered.
import { feeRatesUnknown } from '../bitcoin-custom-fee/custom-fee-rate';
import { FormError } from '../form-error';
import { LoadingSpinner } from '../loading-spinner';
import { FeesListError } from './components/fees-list-error';
import { FeesListItem } from './components/fees-list-item';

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
  isCustomFee?: boolean;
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
    async ({ feeRate, feeValue, time }: OnChooseFeeArgs, label: BtcFeeType) => {
      onSetSelectedFeeType(label);
      const isValid = onValidateBitcoinSpend(feeValue);
      if (!isValid) return;
      await onChooseFee({ feeRate, feeValue, time });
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
          onClick={() => onSelectBtcFeeType({ feeRate, feeValue: value, time }, label)}
        />
      ))}
    </Stack>
  );
}
