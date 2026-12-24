import { useEffect } from 'react';

import { Box, Flex, Stack, styled } from 'leather-styles/jsx';

import { CloseIcon, IconButton, InfoCircleIcon } from '@leather.io/ui';

import { useCurrentAccountId } from '@app/store/accounts/account';
import { useHasActiveInMemoryWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import { useCurrentNetworkState } from '@app/store/networks/networks.hooks';

import { useToast } from './use-toast';

/**
 * HACK -- Cat21: what stays until the person closes it. It stands above the page and
 * moves it down, so it covers no button. It ends with a lock and with a change of the
 * account or the network, because it is about a transaction of theirs. What is said of
 * several transactions in the same words is said once.
 */
export function KeptToast() {
  const { kept, closeKept } = useToast();
  const { fingerprint, accountIndex } = useCurrentAccountId();
  const { id: networkId } = useCurrentNetworkState();
  const isUnlocked = useHasActiveInMemoryWalletSecretKey();

  useEffect(() => () => closeKept(), [closeKept, fingerprint, accountIndex, networkId, isUnlocked]);

  return (
    <div role="status">
      {kept.length === 0 ? null : (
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
            {[...new Set(kept.map(({ message }) => message))].map(message => (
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
