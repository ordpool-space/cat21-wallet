import { useState } from 'react';

import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { Stack } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { SecretKeyGrid } from '@app/ui/components/secret-key/secret-key-grid';
import { SecretKeyWord } from '@app/ui/components/secret-key/secret-key-word';

/** To write down the Secret Key of a wallet that may not be stored. It stands in a form, so its button is none of it. */
export function UnsavedSecretKey({ secretKey }: { secretKey: string }) {
  const [isShown, setIsShown] = useState(false);
  return (
    <Stack gap="space.04">
      <SecretKeyGrid>
        {secretKey.split(' ').map((word, index) => (
          // A word can be there twice.
          <SecretKeyWord key={index} word={isShown ? word : '******'} num={index + 1} />
        ))}
      </SecretKeyGrid>
      <Button
        type="button"
        variant="outline"
        data-testid={SettingsSelectors.ShowSecretKeyBtn}
        onClick={() => setIsShown(!isShown)}
      >
        {isShown ? 'Hide key' : 'Show key'}
      </Button>
    </Stack>
  );
}
