import { useState } from 'react';

import { Stack, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { holdsWallet, lookAtStoredWallet } from '@shared/storage/wallet-of-window';

import { usePhraseOnScreen } from '@app/common/phrase-on-screen';
import { inNewWindowText, keepBesideOtherWalletText } from '@app/common/wallet-change-texts';
import { UnsavedSecretKey } from '@app/pages/onboarding/set-password/components/unsaved-secret-key';

import { OrNotShown } from './secret-key-of-window';

/** Without an answer of the storage another wallet may be there. */
async function isSurelyWithoutWallet() {
  try {
    const { root, id } = await lookAtStoredWallet();
    return id === null && !holdsWallet(root);
  } catch {
    return false;
  }
}

/**
 * The way to a Secret Key that is stored nowhere, in a window that can't store it any more.
 * No password protects it yet. What the person can do with it goes by what is stored at the
 * moment it is shown.
 */
export function UnstoredSecretKey({ secretKey }: { secretKey: string }) {
  const [isShown, setIsShown] = useState(false);
  const [whatNow, setWhatNow] = useState<string | null>(null);
  usePhraseOnScreen('viewed', isShown);

  async function show() {
    setIsShown(true);
    setWhatNow(null);
    setWhatNow((await isSurelyWithoutWallet()) ? inNewWindowText : keepBesideOtherWalletText);
  }

  if (!isShown) {
    return (
      <Button type="button" fullWidth onClick={() => void show()}>
        Show Secret Key
      </Button>
    );
  }
  return (
    <OrNotShown>
      <Stack gap="space.04">
        <UnsavedSecretKey secretKey={secretKey} isShownAtFirst onShowAgain={() => void show()} />
        {whatNow !== null && <styled.p textStyle="label.02">{whatNow}</styled.p>}
      </Stack>
    </OrNotShown>
  );
}
