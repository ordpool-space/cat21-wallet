import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { SettingsSelectors } from '@tests/selectors/settings.selectors';
import { Flex, Stack } from 'leather-styles/jsx';

import { Button, CopyIcon, Eye1ClosedIcon, Eye1Icon } from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: see onBackedUpSecretKey.
import { keepBackedUp } from '@app/common/backed-up-key';
import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';

import { SecretKeyGrid } from './secret-key-grid';
import { SecretKeyWord } from './secret-key-word';

interface SecretKeyProps {
  secretKey: string;
}
export function SecretKey({ secretKey }: SecretKeyProps) {
  const { onCopy, hasCopied } = useClipboard(secretKey || '');
  /* HACK -- Cat21: the words on the page, and those the backup button is ready for: they were
     shown or copied here. Other words are hidden at first. Upstream:
  const [showSecretKey, setShowSecretKey] = useState(false);
  */
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const showSecretKey = shownKey === secretKey;

  const navigate = useNavigate();

  function copyToClipboard() {
    analytics.track('copy_secret_key_to_clipboard');
    // HACK -- Cat21: see `readyKey`. Upstream: onCopy();
    if (onCopy()) setReadyKey(secretKey);
  }

  const secretKeyWords = useMemo(() => secretKey?.split(' '), [secretKey]);

  const onCopyToClipboard = copyToClipboard;
  // HACK -- Cat21: see `readyKey`.
  function toggleSecretKey() {
    setShownKey(showSecretKey ? null : secretKey);
    setReadyKey(secretKey);
  }
  function onBackedUpSecretKey() {
    // HACK -- Cat21: the page for the password asks for it.
    keepBackedUp(secretKey);
    return navigate(RouteUrls.SetPassword);
  }

  return (
    <Stack gap="space.05">
      <SecretKeyGrid>
        {secretKeyWords?.map((word, index) => (
          // HACK -- Cat21: a Secret Key can have a word twice. Upstream: key={word}
          <SecretKeyWord key={index} word={showSecretKey ? word : '******'} num={index + 1} />
        ))}
      </SecretKeyGrid>
      <Flex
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
            onClick={toggleSecretKey}
          >
            {showSecretKey ? 'Hide key' : 'Show key'}
          </Button>
          <Button
            variant="outline"
            iconStart={CopyIcon}
            flex="1"
            p="space.03"
            data-testid={SettingsSelectors.CopyKeyToClipboardBtn}
            onClick={!hasCopied ? onCopyToClipboard : undefined}
          >
            {!hasCopied ? ' Copy' : 'Copied!'}
          </Button>
        </Flex>
        <Button
          variant="solid"
          fullWidth
          data-testid={OnboardingSelectors.BackUpSecretKeyBtn}
          // HACK -- Cat21: see `readyKey`.
          disabled={readyKey !== secretKey}
          onClick={onBackedUpSecretKey}
        >
          I've backed it up
        </Button>
      </Flex>
    </Stack>
  );
}
