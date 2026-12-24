import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';

import { Callout } from '@leather.io/ui';

import { SIGNED_BEFORE } from '@shared/cat21/spent-coin-refusals';

/** Says before the button that a send spends a coin the wallet signed for before. */
export function SignedBeforeNote({ isSigned }: { isSigned: boolean }) {
  if (!isSigned) return null;
  return (
    <Callout variant="warning" data-testid={SharedComponentsSelectors.SignedBefore}>
      {SIGNED_BEFORE}
    </Callout>
  );
}
