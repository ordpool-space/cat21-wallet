import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { HStack, Stack, styled } from 'leather-styles/jsx';

import type { Money } from '@leather.io/models';

import { satsOf } from '@app/common/currency-formatter';
import { chosenRateText } from '@app/common/send/utils';
import { useAmountText } from '@app/features/psbt-signer/hooks/use-amount-text';

/** The fee a request has to be approved for again, for the place beside its button. */
export function ChangedFee({ fee, rate }: { fee: Money; rate: number }) {
  const amountText = useAmountText();
  return (
    <HStack
      alignItems="start"
      justify="space-between"
      mb="space.03"
      data-testid={SendCryptoAssetSelectors.ChangedFee}
    >
      <styled.span textStyle="label.02">Fee</styled.span>
      <Stack alignItems="end" gap="space.00">
        <styled.span textStyle="label.02" data-testid={SendCryptoAssetSelectors.ChangedFeeAmount}>
          {amountText(satsOf(fee))}
        </styled.span>
        <styled.span
          color="ink.text-subdued"
          textStyle="caption.01"
          data-testid={SendCryptoAssetSelectors.ChangedFeeRate}
        >
          {chosenRateText(rate)}
        </styled.span>
      </Stack>
    </HStack>
  );
}
