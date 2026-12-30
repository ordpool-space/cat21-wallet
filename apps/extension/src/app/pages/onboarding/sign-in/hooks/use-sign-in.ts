import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

/* HACK -- Cat21: see submitMnemonicForm. Upstream:
import { resetWallet } from '@leather.io/state';
*/
import { getMnemonicRootKeyFingerprint } from '@leather.io/crypto';
import { delay } from '@leather.io/utils';

// HACK -- Cat21: see submitMnemonicForm.
import { logger } from '@shared/logger';
import { RouteUrls } from '@shared/route-urls';
import { holdsWallet, lookAtStoredWallet, ownWalletId } from '@shared/storage/wallet-of-window';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: see submitMnemonicForm.
import { forgetMade, keepBackedUp } from '@app/common/backed-up-key';
import { compareStoredWallet, keepPhraseToRestore } from '@app/common/phrase-to-restore';
import {
  unreadableWithWordsText,
  walletChangedText,
  walletThereText,
} from '@app/common/wallet-change-texts';
import { useAppDispatch } from '@app/store';
import { inMemoryKeyActions } from '@app/store/in-memory-key/in-memory-key.actions';
import { useLoading } from '@app/store/ui/ui.hooks';

async function simulateShortDelayToAvoidImmediateNavigation() {
  await delay(600);
}

// HACK -- Cat21: see `otherWallet`.
interface OtherWallet {
  is: 'other' | 'unknown';
  goOn(): void;
}

export function useSignIn(canReplace: boolean) {
  /* HACK -- Cat21: the words are not known to be those of the stored wallet. The person
     is asked before anything of it goes. */
  const [otherWallet, setOtherWallet] = useState<OtherWallet | null>(null);
  // HACK -- Cat21: whoever left the page while it waited is not taken to another one.
  const isShown = useRef(true);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
    };
  }, []);

  const [error, setError] = useState<string | undefined>();
  const [isKeyMasked, setIsKeyMasked] = useState(true);

  const { isLoading, setIsLoading, setIsIdle } = useLoading('useSignIn');
  const navigate = useNavigate();

  const textAreaRef = useRef<HTMLTextAreaElement | null>(null);

  const dispatch = useAppDispatch();

  const handleSetError = useCallback(
    (
      message = 'Incorrect Secret Key. Make sure it is 12 or 24 words with spaces between words.'
    ) => {
      setError(message);
      setIsIdle();
      analytics.track('submit_invalid_secret_key');
      return;
    },
    [setError, setIsIdle]
  );

  const submitMnemonicForm = useCallback(
    async (passedValue: string) => {
      setIsLoading();
      const parsedKeyInput = passedValue ? passedValue.trim() : '';

      // empty?
      if (parsedKeyInput.length === 0) {
        handleSetError('Entering your Secret Key is required.');
      }

      if (!validateMnemonic(parsedKeyInput, wordlist)) {
        handleSetError();
        return;
      }

      await simulateShortDelayToAvoidImmediateNavigation();

      /* HACK -- Cat21: until a password is set, nothing of a stored wallet changes. Upstream:
      dispatch(resetWallet());
      dispatch(inMemoryKeyActions.generateWalletKey(parsedKeyInput));
      analytics.track('submit_valid_secret_key');
      void navigate(RouteUrls.SetPassword);
      setIsIdle();
      */
      function goToPassword() {
        analytics.track('submit_valid_secret_key');
        void navigate(RouteUrls.SetPassword);
        setIsIdle();
      }
      const stored = await lookAtStoredWallet().catch((cause: unknown) => {
        logger.error('The storage could not be read', { error: String(cause) });
        return null;
      });
      if (!isShown.current) return;
      if (stored === null) return handleSetError(unreadableWithWordsText);
      if (!holdsWallet(stored.root)) {
        dispatch(inMemoryKeyActions.forgetWalletKeys());
        dispatch(inMemoryKeyActions.generateWalletKey(parsedKeyInput));
        // The person entered these words.
        keepBackedUp(parsedKeyInput);
        forgetMade();
        goToPassword();
        return;
      }
      if (!canReplace) return handleSetError(walletThereText);
      const { id: replacedId, root } = stored;
      if (replacedId === null || replacedId !== ownWalletId()) {
        return handleSetError(walletChangedText);
      }
      const is = compareStoredWallet(root, getMnemonicRootKeyFingerprint(parsedKeyInput));
      const phrase = { secretKey: parsedKeyInput, replacedId, isSameWallet: is === 'same' };
      if (is === 'same') {
        keepPhraseToRestore(phrase);
        goToPassword();
        return;
      }
      setOtherWallet({
        is,
        goOn() {
          keepPhraseToRestore(phrase);
          goToPassword();
        },
      });
      setIsIdle();
    },
    [setIsLoading, dispatch, navigate, setIsIdle, handleSetError, canReplace]
  );

  const toggleKeyMask = useCallback(() => {
    setIsKeyMasked(prev => !prev);
  }, []);

  useEffect(
    () => () => {
      setError(undefined);
      setIsIdle();
    },
    // setIsIdle update change not desired
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [setError]
  );

  return {
    submitMnemonicForm,
    otherWallet,
    ref: textAreaRef,
    error,
    isLoading,
    toggleKeyMask,
    isKeyMasked,
  };
}
