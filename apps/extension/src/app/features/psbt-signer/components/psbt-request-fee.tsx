import { HStack, Stack, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the fiat half is empty when no BTC price is known.
import { formatFiat } from '@app/common/fiat-value';
import { useCalculateBitcoinFiatValue } from '@app/query/common/market-data/market-data.hooks';

import { PsbtRequestDetailsSectionLayout } from './psbt-request-details-section.layout';

export function PsbtRequestFee(props: { fee: Money }) {
  const { fee } = props;
  const calculateBitcoinFiatValue = useCalculateBitcoinFiatValue();
  // HACK -- Cat21: the fee's fiat value, empty when no price is known.
  const fiatFee = formatFiat(calculateBitcoinFiatValue(fee));

  return (
    <PsbtRequestDetailsSectionLayout>
      <HStack alignItems="center" justifyContent="space-between">
        <styled.span textStyle="label.01">Transaction fee</styled.span>
        <Stack alignItems="flex-end" gap="space.01">
          <styled.span textStyle="label.01">{formatCurrency(fee)}</styled.span>
          {/* HACK -- Cat21: no fiat line when no price is known. Upstream:
          <styled.span textStyle="caption.01">
            {formatCurrency(calculateBitcoinFiatValue(fee))}
          </styled.span>
          */}
          {fiatFee ? <styled.span textStyle="caption.01">{fiatFee}</styled.span> : null}
        </Stack>
      </HStack>
    </PsbtRequestDetailsSectionLayout>
  );
}
