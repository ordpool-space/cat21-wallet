import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack, styled } from 'leather-styles/jsx';
import type { AssetConsent } from 'ordpool-sdk/core';

import { Callout } from '@leather.io/ui';

import { Cat21AssetConsent } from '@app/features/cat21-confirmation/cat21-asset-consent';

import { type HighFeeComparison, highFeeCopy } from '../high-fee';
import { useAmountText } from '../hooks/use-amount-text';
import type { HighFee } from '../psbt-signing.types';

interface PsbtHighFeeProps {
  fee: HighFee;
  /** The fee is not checked, so only the request says how high it is. */
  isNamed: boolean;
  comparison: HighFeeComparison;
  given: readonly AssetConsent[];
  onChange(consents: AssetConsent[]): void;
  /** Confirm was pressed, so the box takes no click. */
  isOff: boolean;
}

/** Stands below the fee when it is very high: how high, and the box to tick. */
export function PsbtHighFee({
  fee: { fee, token },
  isNamed,
  comparison,
  given,
  onChange,
  isOff,
}: PsbtHighFeeProps) {
  const amountText = useAmountText();
  return (
    <Callout variant="warning">
      <Stack gap="space.03">
        <styled.span overflowWrap="anywhere" data-testid={SendCryptoAssetSelectors.PsbtHighFee}>
          {highFeeCopy.warning(amountText(fee), isNamed, comparison)}
        </styled.span>
        <Cat21AssetConsent
          request={{ token, statements: [highFeeCopy.consent] }}
          consents={given}
          onChange={onChange}
          isOff={isOff}
        />
      </Stack>
    </Callout>
  );
}
