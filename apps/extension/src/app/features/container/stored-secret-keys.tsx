import { useState } from 'react';

import { Box, Stack } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { usePhraseOnScreen } from '@app/common/phrase-on-screen';

import { OrNotShown } from './or-not-shown';
import { SecretKeyForPassword } from './secret-key-for-password';
import { useWholeStoredWallet } from './use-whole-stored-wallet';

type SecretKeys = NonNullable<
  Exclude<ReturnType<typeof useWholeStoredWallet>, 'reading' | null>['secretKeys']
>;

function EachForPassword({ salt, keys }: SecretKeys) {
  usePhraseOnScreen('viewed');
  return keys.map(({ id, encryptedSecretKey }) => (
    <SecretKeyForPassword
      key={id}
      {...{ encryptedSecretKey, salt }}
      hasTwoWallets={keys.length > 1}
    />
  ));
}

/**
 * The way to the words of a stored wallet this window does not open. The password is asked each
 * time, and nothing is unlocked or stored by it.
 */
export function ViewStoredSecretKeys(secretKeys: SecretKeys) {
  const [views, setViews] = useState(0);
  return (
    <>
      <Button
        data-testid="stored-wallet-view-secret-key"
        variant="outline"
        onClick={() => setViews(views + 1)}
      >
        View Secret Key
      </Button>
      {/* Each click asks for the password anew. */}
      {views > 0 && (
        <Box key={views} maxWidth="400px" width="100%">
          <OrNotShown>
            <Stack gap="space.05">
              <EachForPassword {...secretKeys} />
            </Stack>
          </OrNotShown>
        </Box>
      )}
    </>
  );
}

/** Only for a whole wallet: without one there is nothing to show. */
export function StoredSecretKeys() {
  const wallet = useWholeStoredWallet();
  if (wallet === 'reading' || !wallet?.secretKeys) return null;
  return <ViewStoredSecretKeys {...wallet.secretKeys} />;
}
