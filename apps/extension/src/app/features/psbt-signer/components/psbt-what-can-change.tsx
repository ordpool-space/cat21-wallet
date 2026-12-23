import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack, styled } from 'leather-styles/jsx';
import type { AssetConsent } from 'ordpool-sdk/core';

import { Callout } from '@leather.io/ui';

import { Cat21AssetConsent } from '@app/features/cat21-confirmation/cat21-asset-consent';

import type { WhatCanChange } from '../what-can-change';

interface PsbtWhatCanChangeProps {
  change: WhatCanChange;
  given: readonly AssetConsent[];
  onChange(consents: AssetConsent[]): void;
}

/** What others can change after signing, and one checkbox per coin whose assets can go elsewhere. */
export function PsbtWhatCanChange({ change, given, onChange }: PsbtWhatCanChangeProps) {
  if (change.text === null && change.assets.length === 0) return null;
  return (
    <Callout variant="warning">
      <Stack gap="space.03" data-testid={SendCryptoAssetSelectors.PsbtCanChange}>
        {change.text ? <styled.span overflowWrap="anywhere">{change.text}</styled.span> : null}
        {change.assets.map(asset => (
          <Stack key={asset.token} gap="space.02">
            <styled.span overflowWrap="anywhere">{asset.text}</styled.span>
            <Cat21AssetConsent request={asset} consents={given} onChange={onChange} />
          </Stack>
        ))}
      </Stack>
    </Callout>
  );
}
