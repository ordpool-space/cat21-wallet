import { useEffect, useId, useRef, useState } from 'react';

import { Stack } from 'leather-styles/jsx';

import { Button, Input } from '@leather.io/ui';

import { decryptMnemonic } from '@shared/crypto/mnemonic-encryption';

import { subscribeToLock } from '@app/common/after-other-window';
import { asTyped } from '@app/common/as-typed';
import { canBeSentAgain, notOpenedInOldWindowText } from '@app/common/not-opened-text';
import { ErrorLabel } from '@app/components/error-label';
import { UnsavedSecretKey } from '@app/pages/onboarding/set-password/components/unsaved-secret-key';

interface SecretKeyForPasswordProps {
  encryptedSecretKey: string;
  salt?: string;
  /** Under one salt only one of them opens, which the page says then. */
  hasTwoWallets: boolean;
}
/**
 * Asks for the password and shows the words it opens. Nothing is unlocked or stored by that, and
 * no other window is told.
 */
export function SecretKeyForPassword({
  encryptedSecretKey,
  salt,
  hasTwoWallets,
}: SecretKeyForPasswordProps) {
  const [password, setPassword] = useState('');
  const [secretKey, setSecretKey] = useState<string | null>(null);
  const [error, setError] = useState('');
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
    setError('');
    try {
      const decrypted = await decryptMnemonic({ encryptedSecretKey, password, salt });
      // The wallet was locked meanwhile: the password is asked again.
      if (locks.current === locksBefore) setSecretKey(decrypted.secretKey);
      setPassword('');
    } catch (error) {
      setError(notOpenedInOldWindowText(error, hasTwoWallets));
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
              setError('');
              setPassword(event.currentTarget.value);
            }}
          />
        </Input.Root>
        {error && <ErrorLabel role="alert">{error}</ErrorLabel>}
        <Button
          type="submit"
          aria-busy={isRunning}
          disabled={isRunning || !password || (!!error && !canBeSentAgain(error))}
        >
          Continue
        </Button>
      </Stack>
    </form>
  );
}
