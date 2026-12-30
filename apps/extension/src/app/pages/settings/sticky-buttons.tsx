import { useState } from 'react';

import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { Flex } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { analytics } from '@shared/utils/analytics';

import { useHasKeys } from '@app/common/hooks/auth/use-has-keys';
import { useWalletType } from '@app/common/use-wallet-type';
import { SignOut } from '@app/features/settings/sign-out/sign-out-confirm';
// HACK -- Cat21: see its use below.
import { useLock } from '@app/routes/hooks/use-lock';
import { useHasActiveInMemoryWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';

export function StickyButtons() {
  // HACK -- Cat21: see `use-lock.ts`.
  const lock = useLock();
  const hasDefaultInMemorySecretKey = useHasActiveInMemoryWalletSecretKey();
  const { hasKeys } = useHasKeys();
  const { walletType } = useWalletType();
  const [showSignOut, setShowSignOut] = useState(false);

  return (
    <>
      <Flex
        gap="space.05"
        pb="space.05"
        pt="space.03"
        px="space.05"
        mx="-space.05"
        background="ink.background-primary"
        position="sticky"
        bottom={0}
        boxShadow="contentOverflowFade"
      >
        {hasDefaultInMemorySecretKey && hasKeys && walletType === 'software' && (
          <Button
            variant="outline"
            flex={1}
            data-testid={SettingsSelectors.LockListItem}
            onClick={() => {
              analytics.track('lock_session');
              /* HACK -- Cat21: the password page takes the place of the open one. Upstream:
              void lockWallet({
                afterLock: () => navigate(RouteUrls.Unlock, { state: { from: location.pathname } }),
              });
              */
              void lock();
            }}
          >
            Lock App
          </Button>
        )}

        {hasKeys && (
          <Button
            variant="outline"
            color="red.action-primary-default"
            flex={1}
            data-testid={SettingsSelectors.SignOutListItem}
            onClick={() => {
              setShowSignOut(!showSignOut);
            }}
          >
            Sign Out
          </Button>
        )}
      </Flex>
      {showSignOut && <SignOut onClose={() => setShowSignOut(!showSignOut)} />}
    </>
  );
}
