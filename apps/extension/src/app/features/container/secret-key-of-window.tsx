import { useEffect, useId, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { Stack } from 'leather-styles/jsx';

import { Button, Input } from '@leather.io/ui';

import { decryptMnemonic } from '@shared/crypto/mnemonic-encryption';

import { subscribeToLock } from '@app/common/after-other-window';
import { asTyped } from '@app/common/as-typed';
import { usePhraseOnScreen } from '@app/common/phrase-on-screen';
import { ErrorLabel } from '@app/components/error-label';
import { UnsavedSecretKey } from '@app/pages/onboarding/set-password/components/unsaved-secret-key';
import { useActiveWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import {
  selectWalletSalt,
  useActiveSoftwareKey,
} from '@app/store/software-keys/software-key.selectors';

import { NotShown, OrNotShown } from './or-not-shown';

function AsksPassword({ encryptedSecretKey }: { encryptedSecretKey: string }) {
  const salt = useSelector(selectWalletSalt);
  const [password, setPassword] = useState('');
  const [secretKey, setSecretKey] = useState<string | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const locks = useRef(0);
  const fieldId = useId();

  useEffect(
    () =>
      subscribeToLock(() => {
        locks.current += 1;
        setSecretKey(null);
      }),
    []
  );

  async function show() {
    const locksBefore = locks.current;
    setIsRunning(true);
    try {
      const decrypted = await decryptMnemonic({ encryptedSecretKey, password, salt });
      // The wallet was locked meanwhile: the password is asked again.
      if (locks.current === locksBefore) setSecretKey(decrypted.secretKey);
      setPassword('');
    } catch {
      setHasFailed(true);
    }
    setIsRunning(false);
  }

  if (secretKey !== null) return <UnsavedSecretKey secretKey={secretKey} />;
  return (
    <form
      onSubmit={event => {
        event.preventDefault();
        void show();
      }}
    >
      <Stack gap="space.04">
        <Input.Root>
          <Input.Label htmlFor={fieldId}>Enter your password</Input.Label>
          <Input.Field
            id={fieldId}
            autoFocus
            {...asTyped}
            type="password"
            value={password}
            onChange={event => {
              setHasFailed(false);
              setPassword(event.currentTarget.value);
            }}
          />
        </Input.Root>
        {hasFailed && <ErrorLabel role="alert">The password you entered is invalid</ErrorLabel>}
        <Button type="submit" aria-busy={isRunning} disabled={isRunning || hasFailed || !password}>
          Continue
        </Button>
      </Stack>
    </form>
  );
}

function OfWallet() {
  const key = useActiveSoftwareKey();
  const inMemory = useActiveWalletSecretKey();
  usePhraseOnScreen('viewed');
  if (key?.type === 'software') return <AsksPassword encryptedSecretKey={key.encryptedSecretKey} />;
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
