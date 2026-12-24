import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack, styled } from 'leather-styles/jsx';
import type { AssetConsent } from 'ordpool-sdk/core';

import { Callout } from '@leather.io/ui';
import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { Cat21AssetConsent } from '@app/features/cat21-confirmation/cat21-asset-consent';

import { type WhatCanChange, assetsText, openText } from '../what-can-change';

function amountText(amount: bigint): string {
  return formatCurrency(createMoney(Number(amount), 'BTC'));
}

interface PsbtWhatCanChangeProps {
  change: WhatCanChange;
  given: readonly AssetConsent[];
  onChange(consents: AssetConsent[]): void;
  /** Confirm was pressed, so the boxes take no click. */
  isOff: boolean;
}

/** What others can change after signing, and one checkbox per coin whose assets can go elsewhere. */
export function PsbtWhatCanChange({ change, given, onChange, isOff }: PsbtWhatCanChangeProps) {
  if (change.open === null && change.assets.length === 0) return null;
  return (
    <Callout variant="warning">
      <Stack gap="space.03" data-testid={SendCryptoAssetSelectors.PsbtCanChange}>
        {change.open ? (
          <styled.span overflowWrap="anywhere">{openText(change.open, amountText)}</styled.span>
        ) : null}
        {change.assets.map(asset => {
          const { statement, text } = assetsText(asset, amountText);
          const request = { token: asset.token, statements: [statement] };
          return (
            <Stack key={asset.token} gap="space.02">
              <styled.span overflowWrap="anywhere">{text}</styled.span>
              <Cat21AssetConsent
                request={request}
                consents={given}
                onChange={onChange}
                isOff={isOff}
              />
            </Stack>
          );
        })}
      </Stack>
    </Callout>
  );
}
