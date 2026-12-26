import { PsbtSelectors } from '@tests/selectors/requests.selectors';
import { Stack, styled } from 'leather-styles/jsx';
import type { AssetConsent } from 'ordpool-sdk/core';

import { Callout } from '@leather.io/ui';

import { Cat21AssetConsent } from '@app/features/cat21-confirmation/cat21-asset-consent';

import { coinStandingCopy } from '../coin-standing';

interface PsbtSpentNotCheckedProps {
  token: string;
  given: readonly AssetConsent[];
  onChange(consents: AssetConsent[]): void;
  /** Confirm was pressed, so the box takes no click. */
  isOff: boolean;
}

/** Says that nobody could tell whether a coin of the request is spent, with the box to tick. */
export function PsbtSpentNotChecked({ token, given, onChange, isOff }: PsbtSpentNotCheckedProps) {
  return (
    <Callout variant="warning">
      <Stack gap="space.03">
        <styled.span data-testid={PsbtSelectors.PsbtSpentNotChecked}>
          {coinStandingCopy.notChecked}
        </styled.span>
        <Cat21AssetConsent
          request={{ token, statements: [coinStandingCopy.consent] }}
          consents={given}
          onChange={onChange}
          isOff={isOff}
        />
      </Stack>
    </Callout>
  );
}
