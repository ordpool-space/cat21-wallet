import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';

import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { Box, Stack, styled } from 'leather-styles/jsx';

import { Button, Input, Link } from '@leather.io/ui';

// HACK -- Cat21: see notOpenedText.
import { SecretKeyNotOpenedError } from '@shared/crypto/secret-key-not-opened';
import { RouteUrls } from '@shared/route-urls';
import { StoredWalletError } from '@shared/storage/wallet-of-window';
import { analytics } from '@shared/utils/analytics';

import { asTyped } from '@app/common/as-typed';
import { useKeyActions } from '@app/common/hooks/use-key-actions';
import { buildEnterKeyEvent } from '@app/common/hooks/use-modifier-key';
import { WaitingMessages, useWaitingMessage } from '@app/common/hooks/use-waiting-message';
import { passwordNotCheckedText, twoWalletsText } from '@app/common/wallet-change-texts';
import { Card, Page } from '@app/components/layout';
import { WalletName } from '@app/components/wallet-name';
// HACK -- Cat21: see submit.
import { useHasTwoWallets } from '@app/store/software-keys/software-key.selectors';

import { ErrorLabel } from './error-label';

const waitingMessages: WaitingMessages = {
  '2': 'Verifying password…',
  '10': 'Still working…',
  '20': 'Almost there',
};

const caption =
  'Your password is used to secure your Secret Key and is only used locally on your device.';

/* HACK -- Cat21: a password no key could be derived from was not checked. One whose key could
   not be stored in time is not wrong either. With two wallets under one salt a right password
   may fail to open one. */
function notOpenedText(error: unknown, hasTwoWallets: boolean) {
  if (error instanceof StoredWalletError) return passwordNotCheckedText;
  const reason = error instanceof SecretKeyNotOpenedError ? error.reason : null;
  if (reason === 'not-checked') return passwordNotCheckedText;
  if (reason === 'not-opened' && hasTwoWallets) return twoWalletsText;
  return 'The password you entered is invalid';
}

interface RequestPasswordProps {
  // HACK -- Cat21: the password page goes on by itself. Upstream: onSuccess(): void;
  onSuccess?(): void;
  showForgotPassword?: boolean;
}
export function RequestPassword({ onSuccess, showForgotPassword = false }: RequestPasswordProps) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const { unlockWallet } = useKeyActions();
  // HACK -- Cat21: see submit.
  const hasTwoWallets = useHasTwoWallets();
  const navigate = useNavigate();

  const [isRunning, waitingMessage, startWaitingMessage, stopWaitingMessage] =
    useWaitingMessage(waitingMessages);

  const submit = useCallback(async () => {
    const startUnlockTimeMs = performance.now();
    analytics.track('start_unlock');
    startWaitingMessage();
    setError('');
    try {
      await unlockWallet(password);
      onSuccess?.();
    } catch (error) {
      /* HACK -- Cat21: see notOpenedText. Upstream:
      setError('The password you entered is invalid');
      */
      setError(notOpenedText(error, hasTwoWallets));
    }
    stopWaitingMessage();
    const unlockSuccessTimeMs = performance.now();
    analytics.track('complete_unlock', {
      durationMs: unlockSuccessTimeMs - startUnlockTimeMs,
    });
  }, [startWaitingMessage, stopWaitingMessage, unlockWallet, password, hasTwoWallets, onSuccess]);

  return (
    <Page>
      <Card
        contentStyle={{
          p: 'space.00',
        }}
        header={
          <styled.h1 p="space.04" hideBelow="sm">
            <Box px="space.02">
              {/* HACK -- Cat21: this wallet's name. Upstream: <Logo /> */}
              <WalletName />
            </Box>
          </styled.h1>
        }
        footer={
          <Button
            data-testid={SettingsSelectors.UnlockWalletBtn}
            // HACK -- Cat21: a password that was not checked can be sent again as it is. Upstream:
            // disabled={isRunning || !!error}
            disabled={isRunning || (!!error && error !== passwordNotCheckedText)}
            aria-busy={isRunning}
            onClick={submit}
            variant="solid"
            fullWidth
          >
            Continue
          </Button>
        }
      >
        <Stack gap="space.05" px="space.05" minHeight="330px">
          <styled.h3 textStyle="heading.03">Enter your password</styled.h3>
          <styled.p textStyle="label.02">{(isRunning && waitingMessage) || caption}</styled.p>
          <Input.Root>
            <Input.Label>Enter your password</Input.Label>
            <Input.Field
              autoFocus
              /* HACK -- Cat21: with the spell check off too. Upstream:
              autoCapitalize="off"
              autoComplete="off" */
              {...asTyped}
              type="password"
              data-testid={SettingsSelectors.EnterPasswordInput}
              value={password}
              onChange={event => {
                setError('');
                setPassword(event.currentTarget.value);
              }}
              onKeyUp={buildEnterKeyEvent(submit)}
            />
          </Input.Root>
          {showForgotPassword && (
            <Link width="fit-content" onClick={() => navigate(RouteUrls.ForgotPassword)}>
              Forgot password?
            </Link>
          )}
          {error && <ErrorLabel width="100%">{error}</ErrorLabel>}
        </Stack>
      </Card>
    </Page>
  );
}
