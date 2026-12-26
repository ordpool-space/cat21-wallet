// HACK -- Cat21: see ActionButtons.
import { useState } from 'react';
import { useRouteError } from 'react-router';

import BroadcastError from '@assets/images/unhappy-face-ui.png';
import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { Box, Center, Flex, HStack, Stack, styled } from 'leather-styles/jsx';

import { Button, CopyIcon, Link } from '@leather.io/ui';
import { isError } from '@leather.io/utils';

// HACK -- Cat21: see ErroBoundaryBody.
import { issuesPageUrl, neverSendSecretKeyText } from '@shared/issues-page';

import { Prism } from '@app/common/clarity-prism';
import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
// HACK -- Cat21: see ActionButtons.
import { usePhraseOnScreen } from '@app/common/phrase-on-screen';
import { reloadWindow } from '@app/common/reload-window';
import { isPopupMode } from '@app/common/utils';
import { beforeReloadText } from '@app/common/wallet-change-texts';
import { SecretKeyOfWindow } from '@app/features/container/secret-key-of-window';
import { SendsNotice } from '@app/features/container/sends-notice';
import { compliantErrorBody } from '@app/query/common/compliance-checker/compliance-checker.query';
import { CodeBlock } from '@app/ui/components/codeblock';

import { useToast } from '../toasts/use-toast';
import { buildErrorReport } from './error-report';

function shouldShowContactSupportMessage(errorMsg: string) {
  if (errorMsg.includes(compliantErrorBody)) return false;
  return true;
}

function ErroBoundaryBody() {
  return (
    <styled.span
      data-testid={SharedComponentsSelectors.BroadcastErrorTitle}
      mx="space.05"
      mt="space.05"
      textStyle="label.02"
    >
      {/* HACK -- Cat21: names this wallet and its own issues page. Upstream:
      Leather has crashed. If this problem persists, contact our{' '}
      <Link href="https://app.leather.io/support" target="_blank" textDecoration="underline"> */}
      The CAT-21 wallet has crashed. If this problem persists, tell us on our{' '}
      <Link href={issuesPageUrl} target="_blank" textDecoration="underline">
        <styled.span
          data-testid={SharedComponentsSelectors.BroadcastErrorTitle}
          textStyle="label.02"
        >
          {/* HACK -- Cat21: upstream: support team. */}
          issues page.
        </styled.span>
      </Link>{' '}
      {neverSendSecretKeyText}
    </styled.span>
  );
}

const title = 'Something went wrong';

/* HACK -- Cat21: the text is a fixed list, never the error's own words. Upstream:
const defaultErrorText = 'Unknown error';

function getErrorText(error: unknown) {
  if (!isError(error)) return defaultErrorText;
  return error.stack || defaultErrorText;
}
*/
function getErrorText(error: unknown) {
  return buildErrorReport(error, {
    version: VERSION,
    userAgent: navigator.userAgent,
    bundleUrl: `${window.location.origin}/`,
  });
}

function ErrorIcon() {
  return (
    <Box mt="space.06">
      <img src={BroadcastError} alt="Unhappy user interface cloud" width="106px" />
    </Box>
  );
}

function ErrorTitle() {
  return (
    <styled.span
      data-testid={SharedComponentsSelectors.BroadcastErrorTitle}
      mx="space.05"
      mt="space.05"
      textStyle="heading.05"
      textAlign="center"
    >
      {title}
    </styled.span>
  );
}

interface ErrorCodeBlockProps {
  errorText: string;
}

function ErrorCodeBlock({ errorText }: ErrorCodeBlockProps) {
  if (!errorText) return null;

  return (
    <CodeBlock
      bg="ink.background-secondary"
      borderRadius="sm"
      my="space.05"
      mx="space.05"
      p="space.04"
      prism={Prism}
      code={errorText}
      language="json"
      hideLineHover
    />
  );
}

interface ActionButtonsProps {
  onClickCopy(): void;
}

/* HACK -- Cat21: the way to the Secret Key goes before the reload, which can take it along,
   and so does what became of the transactions, which no page tells any more.
   Upstream has the two buttons "Copy error" and "Reload extension" alone, in one row. */
function ActionButtons({ onClickCopy }: ActionButtonsProps) {
  const [views, setViews] = useState(0);
  usePhraseOnScreen('stored');
  return (
    <Stack width="100%" gap="space.04">
      <SendsNotice />
      <styled.p textStyle="label.02">{beforeReloadText}</styled.p>
      <Button fullWidth onClick={() => setViews(views + 1)}>
        View Secret Key
      </Button>
      {/* Each click asks for the password anew. */}
      {views > 0 && <SecretKeyOfWindow key={views} />}
      <HStack width="100%" gap="space.04">
        <Button flex="1" onClick={onClickCopy} variant="outline">
          <Center gap="5">
            Copy error
            <CopyIcon />
          </Center>
        </Button>
        <Button flex="1" variant="outline" onClick={reloadWindow}>
          Reload extension
        </Button>
      </HStack>
    </Stack>
  );
}

interface ContentWrapperProps {
  errorText: string;
  // HACK -- Cat21: the text on the page does not hold the message.
  errorMessage: string;
}

function ContentWrapper({ errorText, errorMessage }: ContentWrapperProps) {
  return (
    <Flex
      alignItems="center"
      justifyContent="center"
      flexDirection="column"
      width="100%"
      maxWidth="500px"
    >
      <ErrorIcon />
      <ErrorTitle />
      {shouldShowContactSupportMessage(errorMessage) && <ErroBoundaryBody />}
      <ErrorCodeBlock errorText={errorText} />
    </Flex>
  );
}

export function RouterErrorBoundary() {
  const error = useRouteError();
  const toast = useToast();

  const errorText = getErrorText(error);

  /* HACK -- Cat21: what is copied is what is shown. Upstream:
  const { onCopy } = useClipboard(getErrorText(error));
  */
  const errorMessage = isError(error) ? error.message : '';
  const { onCopy } = useClipboard(errorText);

  function onClickCopy() {
    onCopy();
    toast.success('Error copied!');
  }

  const isPopup = isPopupMode();

  // Popup mode: sticky buttons at bottom
  if (isPopup) {
    return (
      <Flex
        minHeight="100vh"
        width="100%"
        flexDirection="column"
        position="relative"
        overflow="hidden"
      >
        {/* Scrollable content area */}
        <Flex
          flex="1"
          overflowY="auto"
          px="space.05"
          pt="space.06"
          pb="120px"
          flexDirection="column"
          alignItems="center"
        >
          <ContentWrapper errorText={errorText} errorMessage={errorMessage} />
        </Flex>

        {/* Sticky buttons at bottom */}
        <Flex
          position="sticky"
          bottom="0"
          width="100%"
          bg="ink.background-primary"
          borderTop="default"
          borderColor="ink.border-transparent"
          p="space.05"
          zIndex="999"
        >
          <Box width="100%" maxWidth="500px" mx="auto">
            <ActionButtons onClickCopy={onClickCopy} />
          </Box>
        </Flex>
      </Flex>
    );
  }

  // Full page mode: original centered layout
  return (
    <Center minHeight="100vh" width="100%" px="space.05" py="space.06">
      <Flex
        alignItems="center"
        justifyContent="center"
        flexDirection="column"
        width="100%"
        maxWidth="500px"
      >
        <ContentWrapper errorText={errorText} errorMessage={errorMessage} />
        <ActionButtons onClickCopy={onClickCopy} />
      </Flex>
    </Center>
  );
}
