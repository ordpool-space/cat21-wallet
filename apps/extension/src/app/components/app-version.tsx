import { styled } from 'leather-styles/jsx';

import { BRANCH_NAME, COMMIT_SHA } from '@shared/environment';

function getVersion() {
  switch (process.env.WALLET_ENVIRONMENT) {
    case 'development':
      return BRANCH_NAME;
    case 'feature':
      return `${BRANCH_NAME}#${COMMIT_SHA?.slice(0, 8)}`;
    default:
      return `v${VERSION}`;
  }
}

/* HACK -- Cat21: the version alone. The wallet asks no server whether a newer
   build of a pull request exists. */
export function AppVersion() {
  return (
    <styled.p textStyle="caption.01" color="ink.text-subdued">
      {getVersion()}
    </styled.p>
  );
}
