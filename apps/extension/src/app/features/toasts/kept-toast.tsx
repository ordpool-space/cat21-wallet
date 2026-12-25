import { useEffect } from 'react';
import { useSelector } from 'react-redux';

import { Box, Flex, Stack, styled } from 'leather-styles/jsx';

import { CloseIcon, IconButton, InfoCircleIcon } from '@leather.io/ui';

import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';

import { useWalletDoor } from '@app/routes/hooks/use-wallet-door';
import { shownWallet } from '@app/routes/page-after-unlock';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useHasActiveInMemoryWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import { useCurrentNetworkState } from '@app/store/networks/networks.hooks';

import { useToast } from './use-toast';

/**
 * HACK -- Cat21: what stays until the person closes it. It stands above the page and
 * moves it down, so it covers no button. It ends with a lock and with a change of the
 * account or the network, because it is about a transaction of theirs. What is said of
 * several transactions in the same words is said once.
 *
 * The result of a send stays over both, each on its own, and is shown while the wallet is
 * open: nobody has read it anywhere else.
 */
export function KeptToast() {
  const { kept, closeKept, closeOthers } = useToast();
  const { fingerprint, accountIndex } = useCurrentAccountId();
  const { id: networkId } = useCurrentNetworkState();
  const isUnlocked = useHasActiveInMemoryWalletSecretKey();

  const shown = useSelector(shownWallet);
  const messages = useWalletDoor() === 'open' ? kept : [];
  const results = messages.filter(({ sentFrom }) => sentFrom !== undefined);
  const others = messages.filter(({ sentFrom }) => sentFrom === undefined);

  useEffect(
    () => () => closeOthers(),
    [closeOthers, fingerprint, accountIndex, networkId, isUnlocked]
  );

  return (
    <div role="status">
      {messages.length === 0 ? null : (
        <Flex
          data-testid="kept-toast"
          alignItems="center"
          bg="ink.text-primary"
          color="ink.background-primary"
          gap="space.03"
          pl="space.05"
          pr="space.03"
          py="space.02"
          width="100%"
        >
          <Box flexShrink={0}>
            <InfoCircleIcon color="ink.background-primary" />
          </Box>
          <Stack flexGrow={1} gap="space.02">
            {results.map(({ message, txids, sentFrom }, index) => (
              <Stack key={txids.at(-1) ?? index} gap="space.01" textStyle="label.02">
                <span>{message}</span>
                {txids.length > 0 && (
                  <styled.span overflowWrap="anywhere">{txids.at(-1)}</styled.span>
                )}
                {sentFrom !== shown && <span>{outcomeUnknownText.elsewhere}</span>}
              </Stack>
            ))}
            {[...new Set(others.map(({ message }) => message))].map(message => (
              <styled.span key={message} textStyle="label.02">
                {message}
              </styled.span>
            ))}
          </Stack>
          <IconButton
            aria-label="Close"
            icon={<CloseIcon color="ink.background-primary" />}
            _hover={{ bg: 'ink.action-primary-hover' }}
            _active={{ bg: 'ink.action-primary-hover' }}
            _focusVisible={{ outline: '2px solid {colors.ink.background-primary}' }}
            onClick={() => closeKept()}
          />
        </Flex>
      )}
    </div>
  );
}
