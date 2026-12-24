import { type ReactNode, useEffect, useSyncExternalStore } from 'react';

import { Box, Flex, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { requestKeyParam } from '@shared/messaging/answer-on-window-close';
import { oldWindow, subscribeToOldWindow } from '@shared/storage/wallet-of-window';
import { closeWindow } from '@shared/utils';

import { initialSearchParams } from '@app/common/initial-search-params';
import { nothingSignedText } from '@app/common/nothing-signed';
import { phraseOnScreen, subscribeToPhraseOnScreen } from '@app/common/phrase-on-screen';
import { reloadWindow } from '@app/common/reload-window';
import {
  phraseNotSavedText,
  reloadedText,
  walletChangedText,
} from '@app/common/wallet-change-texts';
import { useToast } from '@app/features/toasts/use-toast';
import { hasSignedHere } from '@app/store/unlock-id';

const reloadedKey = 'cat21-window-reloaded';
/** A window the browser does not close is there still after this. */
const closeWaitMs = 1_000;

/** A window that was opened for one request, of a site or of an agent. */
function isRequestWindow() {
  return [requestKeyParam, 'cat21RequestId', 'tabId'].some(name => initialSearchParams.has(name));
}

function reloadAndTell() {
  sessionStorage.setItem(reloadedKey, 'yes');
  reloadWindow();
}

/**
 * A window whose wallet is not the stored one any more. It closes when that wallet was
 * removed and reloads when another one is stored. A Secret Key on the screen stays until
 * the person goes on, and so does a request: its window would ask the same for the other
 * wallet. The site hears of a request as it does of every window that closes.
 */
export function OldWindow({ children }: { children: ReactNode }) {
  const old = useSyncExternalStore(subscribeToOldWindow, oldWindow);
  const phrase = useSyncExternalStore(subscribeToPhraseOnScreen, phraseOnScreen);
  const isStoppedRequest = old === 'changed' && phrase === null && isRequestWindow();
  const { keep } = useToast();

  useEffect(() => {
    if (sessionStorage.getItem(reloadedKey) === null) return;
    sessionStorage.removeItem(reloadedKey);
    keep({ message: reloadedText, txids: [] });
  }, [keep]);

  useEffect(() => {
    if (old === null || phrase !== null || isStoppedRequest) return;
    if (old === 'changed') {
      reloadAndTell();
      return;
    }
    closeWindow();
    const timer = setTimeout(reloadAndTell, closeWaitMs);
    return () => clearTimeout(timer);
  }, [old, phrase, isStoppedRequest]);

  const phraseText = phrase === 'unsaved' ? phraseNotSavedText : walletChangedText;
  const requestText = hasSignedHere() ? walletChangedText : nothingSignedText;
  // The page stays in one place of the tree, so what was typed in it stays too.
  return (
    <>
      {old !== null && (phrase !== null || isStoppedRequest) && (
        <Flex
          role="alert"
          data-testid="old-window"
          alignItems="center"
          bg="yellow.background-primary"
          gap="space.04"
          px="space.05"
          py="space.03"
          width="100%"
        >
          <styled.span flexGrow={1} textStyle="label.02">
            {isStoppedRequest ? requestText : phraseText}
          </styled.span>
          {isStoppedRequest ? (
            <Button onClick={() => closeWindow()}>Close</Button>
          ) : (
            <Button onClick={reloadWindow}>Reload</Button>
          )}
        </Flex>
      )}
      <Box display="contents" inert={isStoppedRequest}>
        {children}
      </Box>
    </>
  );
}
