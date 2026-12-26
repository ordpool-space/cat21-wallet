import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack, styled } from 'leather-styles/jsx';
import type { AssetConsent } from 'ordpool-sdk/core';

import { Callout } from '@leather.io/ui';

import { Cat21AssetConsent } from '@app/features/cat21-confirmation/cat21-asset-consent';

import { coinOnNetworkCopy } from '../coin-on-network';
import { useAmountText } from '../hooks/use-amount-text';
import type { UnknownFee } from '../psbt-signing.types';
import { unknownFeeCopy } from '../unknown-fee';
import { PsbtRequestDetailsSectionLayout } from './psbt-request-details-section.layout';

/** Stands where the fee is shown while the coins are read. */
export function PsbtFeeReading() {
  return (
    <PsbtRequestDetailsSectionLayout>
      <Stack gap="space.02">
        <styled.span textStyle="label.01">Transaction fee</styled.span>
        <styled.span textStyle="body.02" color="ink.text-subdued">
          {coinOnNetworkCopy.feeReading}
        </styled.span>
      </Stack>
    </PsbtRequestDetailsSectionLayout>
  );
}

interface PsbtUnknownFeeProps {
  fee: UnknownFee;
  given: readonly AssetConsent[];
  onChange(consents: AssetConsent[]): void;
  /** Confirm was pressed, so the boxes take no click. */
  isOff: boolean;
}

/**
 * Stands where the fee is shown when a coin of the transaction is not known:
 * why, what the request itself says where that holds, and the box to tick
 * where one is needed.
 */
export function PsbtUnknownFee({ fee, given, onChange, isOff }: PsbtUnknownFeeProps) {
  const amountText = useAmountText();
  const { named, token, why } = fee;

  return (
    <PsbtRequestDetailsSectionLayout>
      <Stack gap="space.03">
        <styled.span textStyle="label.01">Transaction fee</styled.span>
        <Callout variant="warning">
          <Stack gap="space.03">
            <styled.span data-testid={SendCryptoAssetSelectors.PsbtFeeUnknown}>
              {why === 'coin-unknown'
                ? coinOnNetworkCopy.feeUnknown
                : coinOnNetworkCopy.feeNotChecked}
            </styled.span>
            {named === null ? null : (
              <styled.span
                overflowWrap="anywhere"
                data-testid={SendCryptoAssetSelectors.PsbtFeeNamed}
              >
                {unknownFeeCopy.named(amountText(named))}
              </styled.span>
            )}
            {token === null ? null : (
              <Cat21AssetConsent
                request={{ token, statements: [unknownFeeCopy.consent] }}
                consents={given}
                onChange={onChange}
                isOff={isOff}
              />
            )}
          </Stack>
        </Callout>
      </Stack>
    </PsbtRequestDetailsSectionLayout>
  );
}
