import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack, styled } from 'leather-styles/jsx';

import { coinOnNetworkCopy } from '../coin-on-network';
import { PsbtRequestDetailsSectionLayout } from './psbt-request-details-section.layout';

interface PsbtUnknownFeeProps {
  why: 'reading' | 'coin-unknown' | 'coin-not-checked';
}

/** Stands where the fee is shown, without a figure: a coin of the transaction is not known. */
export function PsbtUnknownFee({ why }: PsbtUnknownFeeProps) {
  return (
    <PsbtRequestDetailsSectionLayout>
      <Stack gap="space.02">
        <styled.span textStyle="label.01">Transaction fee</styled.span>
        {why === 'reading' ? (
          <styled.span textStyle="body.02" color="ink.text-subdued">
            {coinOnNetworkCopy.feeReading}
          </styled.span>
        ) : (
          <styled.span textStyle="body.02" data-testid={SendCryptoAssetSelectors.PsbtFeeUnknown}>
            {why === 'coin-unknown'
              ? coinOnNetworkCopy.feeUnknown
              : coinOnNetworkCopy.feeNotChecked}
          </styled.span>
        )}
      </Stack>
    </PsbtRequestDetailsSectionLayout>
  );
}
