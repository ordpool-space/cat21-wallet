import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { HStack, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';

import { satsOf } from '@app/common/currency-formatter';

import { useAmountText } from '../hooks/use-amount-text';
import { PsbtRequestDetailsSectionLayout } from './psbt-request-details-section.layout';

interface PsbtRequestFeeProps {
  /** HACK -- Cat21: null when the outputs take more than the inputs hold. Upstream: fee: Money; */
  fee: Money | null;
  /** HACK -- Cat21: a signature of ours leaves inputs or outputs open, and with them the fee. */
  canChange: boolean;
}

/* HACK -- Cat21: also says when the final fee can be another one. Upstream:
export function PsbtRequestFee(props: { fee: Money }) {
  const { fee } = props; */
export function PsbtRequestFee(props: PsbtRequestFeeProps) {
  const { canChange, fee } = props;
  // HACK -- Cat21: the text of an amount in the unit of its size. Upstream:
  // const calculateBitcoinFiatValue = useCalculateBitcoinFiatValue();
  const amountText = useAmountText();

  return (
    <PsbtRequestDetailsSectionLayout>
      {/* HACK -- Cat21: an amount that does not fit beside the label has its own line. Upstream:
      <HStack alignItems="center" justifyContent="space-between"> */}
      <HStack alignItems="center" flexWrap="wrap" justifyContent="space-between">
        <styled.span textStyle="label.01">Transaction fee</styled.span>
        {/* HACK -- Cat21: one text with the value in dollars behind it, and no figure without a
            fee. Upstream has two lines:
        <Stack alignItems="flex-end" gap="space.01">
          <styled.span textStyle="label.01">{formatCurrency(fee)}</styled.span>
          <styled.span textStyle="caption.01">
            {formatCurrency(calculateBitcoinFiatValue(fee))}
          </styled.span>
        </Stack> */}
        {fee === null ? null : (
          <styled.span textStyle="label.01" textAlign="right" width="min-content" flexGrow={1}>
            {amountText(satsOf(fee))}
          </styled.span>
        )}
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
