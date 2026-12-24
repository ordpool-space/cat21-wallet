import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { HStack, Stack, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';

import { formatCurrency } from '@app/common/currency-formatter';
// HACK -- Cat21: the fiat half is empty when no BTC price is known.
import { formatFiat } from '@app/common/fiat-value';
import { useCalculateBitcoinFiatValue } from '@app/query/common/market-data/market-data.hooks';

import { PsbtRequestDetailsSectionLayout } from './psbt-request-details-section.layout';

interface PsbtRequestFeeProps {
  fee: Money;
  /** HACK -- Cat21: a signature of ours leaves inputs or outputs open, and with them the fee. */
  canChange: boolean;
}

/* HACK -- Cat21: also says when the final fee can be another one. Upstream:
export function PsbtRequestFee(props: { fee: Money }) {
  const { fee } = props; */
export function PsbtRequestFee(props: PsbtRequestFeeProps) {
  const { canChange, fee } = props;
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
      {canChange ? (
        <styled.p
          textStyle="caption.01"
          mt="space.03"
          data-testid={SendCryptoAssetSelectors.PsbtFeeCanChange}
        >
          Others can still change this transaction, so the final fee can be different.
        </styled.p>
      ) : null}
    </PsbtRequestDetailsSectionLayout>
  );
}
