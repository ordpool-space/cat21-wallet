import { useLocation } from 'react-router';

import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import get from 'lodash.get';

import { Callout } from '@leather.io/ui';

const texts = {
  locked: 'The wallet was locked. Check your activity before you start again.',
  reloaded: 'This page was loaded again. Check your activity before you start again.',
};

/** Why an action starts at its beginning (`startOfAction`). */
export function StartAgainNote() {
  const reason: unknown = get(useLocation().state, 'startAgain');
  if (reason !== 'locked' && reason !== 'reloaded') return null;
  return (
    <Callout variant="warning" data-testid={SharedComponentsSelectors.StartAgain}>
      {texts[reason]}
    </Callout>
  );
}
