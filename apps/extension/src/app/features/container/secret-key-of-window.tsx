import { useSelector } from 'react-redux';

import { usePhraseOnScreen } from '@app/common/phrase-on-screen';
import { UnsavedSecretKey } from '@app/pages/onboarding/set-password/components/unsaved-secret-key';
import { useActiveWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import {
  selectWalletSalt,
  useActiveSoftwareKey,
  useHasTwoWallets,
} from '@app/store/software-keys/software-key.selectors';

import { NotShown, OrNotShown } from './or-not-shown';
import { SecretKeyForPassword } from './secret-key-for-password';

function OfWallet() {
  const key = useActiveSoftwareKey();
  const salt = useSelector(selectWalletSalt);
  const hasTwoWallets = useHasTwoWallets();
  const inMemory = useActiveWalletSecretKey();
  usePhraseOnScreen('viewed');
  if (key?.type === 'software') {
    const { encryptedSecretKey } = key;
    return <SecretKeyForPassword {...{ encryptedSecretKey, salt, hasTwoWallets }} />;
  }
  // No password protects it yet.
  if (!key && inMemory) return <UnsavedSecretKey secretKey={inMemory} />;
  return <NotShown />;
}

/**
 * The Secret Key of the wallet this window shows, whichever one is stored. The password is
 * asked each time and opens the Secret Key alone, for this place: the wallet stays as locked
 * as it was, nothing is stored, and no other window is told.
 */
export function SecretKeyOfWindow() {
  return (
    <OrNotShown>
      <OfWallet />
    </OrNotShown>
  );
}
