import { type ReactNode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';

import { Stack, styled } from 'leather-styles/jsx';

import { Button, ClosedOverlays } from '@leather.io/ui';

import { oldWindow, subscribeToOldWindow } from '@shared/storage/wallet-of-window';
import { closeWindowAsAsked } from '@shared/utils';

import { forgetKeys, subscribeToLock } from '@app/common/after-other-window';
import { nothingSignedText } from '@app/common/nothing-signed';
import {
  isBeingTyped,
  isToldByItsPage,
  phraseOnScreen,
  subscribeToPhraseOnScreen,
} from '@app/common/phrase-on-screen';
import { phraseToRestore } from '@app/common/phrase-to-restore';
import { reloadWindow } from '@app/common/reload-window';
import { isRequestWindow } from '@app/common/request-window';
import { StoredWalletNotice } from '@app/common/stored-wallet-notice';
import {
  oldRequestWindowText,
  oldWindowText,
  phraseOnlyHereText,
  typedNotSavedText,
  walletChangedText,
} from '@app/common/wallet-change-texts';
import { useActiveWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import { useHasLedgerKeys } from '@app/store/ledger/ledger.selectors';
import { useActiveSoftwareKey } from '@app/store/software-keys/software-key.selectors';
import { hasSignedHere } from '@app/store/unlock-id';

import { SecretKeyOfWindow } from './secret-key-of-window';
import { SendsNotice, useSendsOfWindow } from './sends-notice';
import { UnstoredSecretKey } from './unstored-secret-key';

/** What the person has to know, and to do in this order. */
function Notice({
  phrase,
  isRequest,
}: {
  phrase: ReturnType<typeof phraseOnScreen>;
  isRequest: boolean;
}) {
  const hasSoftwareKey = !!useActiveSoftwareKey();
  const inMemory = useActiveWalletSecretKey();
  const isLedger = useHasLedgerKeys();
  const [views, setViews] = useState(0);
  const canView = hasSoftwareKey;
  // Words of the page that are stored nowhere, also a part of them, go with a reload.
  const isUnsaved = phrase === 'unsaved';
  const hasPhraseOnScreen = isUnsaved || phrase === 'stored';
  const isTyped = useSyncExternalStore(subscribeToPhraseOnScreen, isBeingTyped);
  const hasSent = useSendsOfWindow().length > 0;

  // Entered in place of the window's own wallet, or made in a window without one.
  const wordsOnlyHere = phraseToRestore()?.secretKey ?? (hasSoftwareKey ? null : inMemory);

  // They are gone with this window, so nothing here leads out of it.
  if (wordsOnlyHere) {
    return (
      <>
        <styled.p textStyle="label.02">{phraseOnlyHereText}</styled.p>
        <UnstoredSecretKey secretKey={wordsOnlyHere} />
        {isTyped && <styled.p textStyle="label.02">{typedNotSavedText}</styled.p>}
      </>
    );
  }
  // Any way out would take along what stands in the fields.
  if (isTyped) {
    return (
      <>
        <styled.p textStyle="label.02">{walletChangedText}</styled.p>
        <styled.p textStyle="label.02">{typedNotSavedText}</styled.p>
      </>
    );
  }

  function text() {
    // What this window signed may be sent, so nobody is asked to start again.
    if (isRequest && (hasSignedHere() || hasSent)) return walletChangedText;
    if (isUnsaved) return walletChangedText;
    if (!canView && !hasPhraseOnScreen) return isRequest ? nothingSignedText : walletChangedText;
    return isRequest ? oldRequestWindowText : oldWindowText;
  }

  // A window without a wallet and without a Secret Key has nothing to lose.
  if (!canView && !hasPhraseOnScreen && !isLedger && !isRequest) {
    return <StoredWalletNotice stop="there" unsavedSecretKey={null} />;
  }

  return (
    <>
      <styled.p textStyle="label.02">{text()}</styled.p>
      {canView && (
        <Button fullWidth onClick={() => setViews(views + 1)}>
          View Secret Key
        </Button>
      )}
      {/* Each click asks for the password anew. */}
      {views > 0 && <SecretKeyOfWindow key={views} />}
      {!isUnsaved && <WayOut isRequest={isRequest} />}
    </>
  );
}

function WayOut({ isRequest }: { isRequest: boolean }) {
  return (
    <>
      {isRequest ? (
        // Loaded again it would ask the same for the wallet that is stored now.
        <Button fullWidth variant="outline" onClick={closeWindowAsAsked}>
          Close
        </Button>
      ) : (
        <Button fullWidth variant="outline" onClick={reloadWindow}>
          Reload
        </Button>
      )}
    </>
  );
}

/**
 * For a window whose wallet the person removed elsewhere. It stays only for a transaction that
 * may be out, so there is no way to the Secret Key.
 */
function NoticeOfLeaving() {
  return (
    <>
      <styled.p textStyle="label.02">{walletChangedText}</styled.p>
      <Button fullWidth variant="outline" onClick={closeWindowAsAsked}>
        Close
      </Button>
    </>
  );
}

/**
 * A window whose wallet is not the stored one any more. It can be the only place that still
 * shows the Secret Key of its wallet, so it goes only when the person closes or reloads it.
 * This stands in place of every page, so that nobody sends to an address of that wallet; only
 * a page with a Secret Key on it stays. The page of a request is hidden and goes on, because
 * it still answers its site when a transaction was on its way. No sheet or menu stays
 * open, because it would lie over the notice, and the one with the accounts shows addresses.
 */
export function OldWindow({ children }: { children: ReactNode }) {
  const old = useSyncExternalStore(subscribeToOldWindow, oldWindow);
  const phrase = useSyncExternalStore(subscribeToPhraseOnScreen, phraseOnScreen);
  const hasPhraseOnScreen = phrase === 'unsaved' || phrase === 'stored';
  const isStopped = old !== null && !hasPhraseOnScreen;
  const isRequest = isRequestWindow();
  const isToldBelow = useSyncExternalStore(subscribeToPhraseOnScreen, isToldByItsPage);
  const sends = useSendsOfWindow();
  const hasUnclearSend = sends.some(({ outcome }) => outcome === 'unclear');
  const [isLeaving, setIsLeaving] = useState(false);
  // It takes the words off the screen, not the person, so the way back to them stays.
  const [wasLockedSince, setWasLockedSince] = useState(false);
  useEffect(
    () =>
      subscribeToLock(() => {
        if (oldWindow() !== null) setWasLockedSince(true);
      }),
    []
  );
  const hasLeft = old === 'removed' && phrase === null && !wasLockedSince;
  // For good, so that the way to the Secret Key does not come back.
  if (!isLeaving && hasLeft && hasUnclearSend) setIsLeaving(true);

  // Before the notice is drawn.
  useLayoutEffect(() => {
    if (isLeaving) forgetKeys();
  }, [isLeaving]);

  // The page stays in one place of the tree, so what was typed in it stays too.
  return (
    <>
      {old !== null && (!isToldBelow || sends.length > 0) && (
        <Stack
          role="alert"
          data-testid="old-window"
          bg="yellow.background-primary"
          gap="space.03"
          p="space.05"
          width="100%"
        >
          <SendsNotice />
          {isLeaving && <NoticeOfLeaving />}
          {!isLeaving && !isToldBelow && <Notice phrase={phrase} isRequest={isRequest} />}
        </Stack>
      )}
      {(!isStopped || isRequest) && (
        // As high as the page would be without it.
        <div style={{ display: isStopped ? 'none' : 'block', height: '100%' }} inert={isStopped}>
          <ClosedOverlays areClosed={old !== null}>{children}</ClosedOverlays>
        </div>
      )}
    </>
  );
}
