import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';

import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { Box, Stack, styled } from 'leather-styles/jsx';

import { Button, Input, Link } from '@leather.io/ui';

// HACK -- Cat21: see logNotOpened.
import { SecretKeyNotOpenedError } from '@shared/crypto/secret-key-not-opened';
import { logger } from '@shared/logger';
import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

import { asTyped } from '@app/common/as-typed';
import { useKeyActions } from '@app/common/hooks/use-key-actions';
import { buildEnterKeyEvent } from '@app/common/hooks/use-modifier-key';
import { WaitingMessages, useWaitingMessage } from '@app/common/hooks/use-waiting-message';
// HACK -- Cat21: see submit.
import { canBeSentAgain, notOpenedText } from '@app/common/not-opened-text';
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

/* HACK -- Cat21: a wrong password is no error. Of any other reason only the kind is logged:
   the text of an error can name what it failed on. */
function logNotOpened(error: unknown) {
  const reason = error instanceof SecretKeyNotOpenedError ? error.reason : 'unknown';
  if (reason === 'not-opened') return;
  logger.error('The wallet was not unlocked', {
    reason,
    error: error instanceof Error ? error.name : typeof error,
  });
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
      logNotOpened(error);
      setError(notOpenedText(error, hasTwoWallets, showForgotPassword));
    }
    stopWaitingMessage();
    const unlockSuccessTimeMs = performance.now();
    analytics.track('complete_unlock', {
      durationMs: unlockSuccessTimeMs - startUnlockTimeMs,
    });
  }, [
    startWaitingMessage,
    stopWaitingMessage,
    unlockWallet,
    password,
    hasTwoWallets,
    showForgotPassword,
    onSuccess,
  ]);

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
            // HACK -- Cat21: see canBeSentAgain. Upstream:
            // disabled={isRunning || !!error}
            disabled={isRunning || (!!error && !canBeSentAgain(error))}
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
          {/* HACK -- Cat21: the fade of the button bar reaches 56px up (`contentOverflowFade`), and
              the room below keeps it off the last line. Upstream:
          {error && <ErrorLabel width="100%">{error}</ErrorLabel>} */}
          {error && (
            <ErrorLabel width="100%" pb="space.09">
              {error}
            </ErrorLabel>
          )}
        </Stack>
      </Card>
    </Page>
  );
}
