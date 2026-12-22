import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack, styled } from 'leather-styles/jsx';

import { coinOnNetworkCopy } from '../coin-on-network';
import { PsbtRequestDetailsSectionLayout } from './psbt-request-details-section.layout';

interface PsbtUnknownFeeProps {
  isReading: boolean;
}

/** Stands where the fee is shown, without a figure: a coin of the transaction is not known. */
export function PsbtUnknownFee({ isReading }: PsbtUnknownFeeProps) {
  return (
    <PsbtRequestDetailsSectionLayout>
      <Stack gap="space.02">
        <styled.span textStyle="label.01">Transaction fee</styled.span>
        {isReading ? (
          <styled.span textStyle="body.02" color="ink.text-subdued">
            {coinOnNetworkCopy.feeReading}
          </styled.span>
        ) : (
          <styled.span textStyle="body.02" data-testid={SendCryptoAssetSelectors.PsbtFeeUnknown}>
            {coinOnNetworkCopy.feeUnknown}
          </styled.span>
        )}
      </Stack>
    </PsbtRequestDetailsSectionLayout>
  );
}
