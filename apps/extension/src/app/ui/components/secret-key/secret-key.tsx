import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
// HACK -- Cat21: Box, see `WaitsForEnd` below.
import { Box, Flex, Stack } from 'leather-styles/jsx';

import { Button, CopyIcon, Eye1ClosedIcon, Eye1Icon } from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: see onBackedUpSecretKey.
import { keepBackedUp } from '@app/common/backed-up-key';
import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
// HACK -- Cat21: see `isReady`.
import { EndOfShown, WaitsForEnd, scrollToSee } from '@app/features/shown-fee/end-of-shown';

import { SecretKeyGrid } from './secret-key-grid';
import { SecretKeyWord } from './secret-key-word';
// HACK -- Cat21: see `isReady`.
import { useBarAfterWords } from './use-bar-after-words';
import { useWordsSeen } from './use-words-seen';

interface SecretKeyProps {
  secretKey: string;
  /**
   * HACK -- Cat21: asked right before the words are shown or copied. Left out for a Secret Key
   * that is stored nowhere yet: no password protects it, so there is no lock to ask about.
   * `areShown` is asked once the answer is there, since an earlier press can show the words
   * meanwhile.
   */
  mayGive?(areShown: () => boolean): Promise<boolean>;
}
export function SecretKey({ secretKey, mayGive }: SecretKeyProps) {
  const { onCopy, hasCopied } = useClipboard(secretKey || '');
  /* HACK -- Cat21: the words on the page, and those the backup button is ready for: they were
     copied here, or shown until the last one was in the window. Other words are hidden at first.
     Upstream:
  const [showSecretKey, setShowSecretKey] = useState(false);
  */
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const showSecretKey = shownKey === secretKey;
  // HACK -- Cat21: for `areShown` of `mayGive`.
  const isShownRef = useRef(showSecretKey);
  useLayoutEffect(() => {
    isShownRef.current = showSecretKey;
  }, [showSecretKey]);

  const navigate = useNavigate();

  function copyToClipboard() {
    analytics.track('copy_secret_key_to_clipboard');
    // HACK -- Cat21: see `readyKey`. Upstream: onCopy();
    if (onCopy()) setReadyKey(secretKey);
  }

  const secretKeyWords = useMemo(() => secretKey?.split(' '), [secretKey]);

  const onCopyToClipboard = copyToClipboard;
  /* HACK -- Cat21: in a small window the words start below its lower edge, behind the buttons.
     Where all of them are in view the page stays as it is. */
  const wordsRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);
  const isBarAfterWords = useBarAfterWords(buttonsRef);
  /* HACK -- Cat21: hidden words that go by are not seen, and seen words stay seen when they are
     hidden: the person had them all. */
  const { isSeen, isToScroll, setBar, setEnd } = useWordsSeen(showSecretKey ? secretKey : null);
  const isReady = readyKey === secretKey || isSeen;
  const waitsForWords = isToScroll && !isReady;
  const waitId = useId();
  function bringWordsIntoView() {
    if (!wordsRef.current || !buttonsRef.current) return;
    const { top, bottom } = wordsRef.current.getBoundingClientRect();
    if (top >= 0 && bottom <= buttonsRef.current.getBoundingClientRect().top) return;
    wordsRef.current.scrollIntoView({ block: 'start' });
  }
  // HACK -- Cat21: see `readyKey` and `bringWordsIntoView`.
  function toggleSecretKey() {
    if (!showSecretKey) bringWordsIntoView();
    setShownKey(showSecretKey ? null : secretKey);
    if (isReady) setReadyKey(secretKey);
  }
  // HACK -- Cat21: see `mayGive`.
  async function giveWords(give: () => void) {
    if (mayGive && !(await mayGive(() => isShownRef.current))) return;
    give();
  }
  function onBackedUpSecretKey() {
    // HACK -- Cat21: the page for the password asks for it.
    keepBackedUp(secretKey);
    return navigate(RouteUrls.SetPassword);
  }

  return (
    <Stack gap="space.05">
      <SecretKeyGrid ref={wordsRef}>
        {secretKeyWords?.map((word, index) => (
          // HACK -- Cat21: a Secret Key can have a word twice. Upstream: key={word}
          <SecretKeyWord key={index} word={showSecretKey ? word : '******'} num={index + 1} />
        ))}
        {/* HACK -- Cat21: see `isReady`. */}
        <EndOfShown end={setEnd} bottom={0} />
      </SecretKeyGrid>
      <Flex
        // HACK -- Cat21: a footer, as `useSeen` looks for one. See `useBarAfterWords` for its place.
        as="footer"
        style={isBarAfterWords ? { position: 'static' } : undefined}
        ref={buttonsRef}
        gap="space.02"
        pb="space.05"
        pt="space.03"
        background="ink.background-primary"
        boxShadow="contentOverflowFade"
        position="sticky"
        bottom={0}
        flexDirection="column"
      >
        <Flex gap="space.04" direction="row">
          <Button
            variant="outline"
            iconStart={showSecretKey ? Eye1ClosedIcon : Eye1Icon}
            flex="1"
            p="space.03"
            data-testid={SettingsSelectors.ShowSecretKeyBtn}
            // HACK -- Cat21: see `mayGive`. Upstream: onClick={toggleSecretKey}
            onClick={showSecretKey ? toggleSecretKey : () => void giveWords(toggleSecretKey)}
          >
            {showSecretKey ? 'Hide key' : 'Show key'}
          </Button>
          <Button
            variant="outline"
            iconStart={CopyIcon}
            flex="1"
            p="space.03"
            data-testid={SettingsSelectors.CopyKeyToClipboardBtn}
            /* HACK -- Cat21: see `mayGive`. Upstream:
            onClick={!hasCopied ? onCopyToClipboard : undefined} */
            onClick={!hasCopied ? () => void giveWords(onCopyToClipboard) : undefined}
          >
            {!hasCopied ? ' Copy' : 'Copied!'}
          </Button>
        </Flex>
        <Box ref={setBar}>
          {/* HACK -- Cat21: why the button waits. It is read out when it comes, since a button that
              is off takes no focus. */}
          <Box role="status" pb={waitsForWords ? 'space.02' : '0'}>
            <WaitsForEnd id={waitId} text={waitsForWords ? scrollToSee.words : null} />
          </Box>
          <Button
            variant="solid"
            fullWidth
            data-testid={OnboardingSelectors.BackUpSecretKeyBtn}
            // HACK -- Cat21: see `isReady`.
            disabled={!isReady}
            aria-describedby={waitsForWords ? waitId : undefined}
            onClick={onBackedUpSecretKey}
          >
            I've backed it up
          </Button>
        </Box>
      </Flex>
    </Stack>
  );
}
