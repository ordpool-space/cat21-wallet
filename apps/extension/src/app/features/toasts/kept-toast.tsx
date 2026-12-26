import { useEffect } from 'react';
import { useSelector } from 'react-redux';

import { Box, Flex, Stack, styled } from 'leather-styles/jsx';

import { CloseIcon, IconButton, InfoCircleIcon } from '@leather.io/ui';

import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import { LIMITS_OF_ANOTHER_ACCOUNT } from '@shared/cat21/stored-agent-policy';
import { logger } from '@shared/logger';
import { lookAtStoredWallet } from '@shared/storage/wallet-of-window';

import { useWalletDoor } from '@app/routes/hooks/use-wallet-door';
import { shownWallet } from '@app/routes/page-after-unlock';
import { useCurrentAgentPolicyAccountKey } from '@app/store/agent-policy/agent-policy.hooks';

import { type KeptMessage, useToast } from './use-toast';

/**
 * HACK -- Cat21: what stays until the person closes it. It stands above the page and
 * moves it down, so it covers no button. Each line is about one transaction, or about a line
 * of them that take each other's place, and names the last of it, or about the spending limits.
 *
 * It stays over a lock and over a change of the account or the network, and then says that it
 * is about another one. It is shown while the wallet is open: nobody has read it anywhere else.
 * It ends in this window with the wallet, once that is removed. A window also shows no wallet when
 * its stored state could not be read, or not in time, so what is stored decides.
 */
export function KeptToast() {
  const { kept, closeKept } = useToast();
  const shown = useSelector(shownWallet);
  const accountKey = useCurrentAgentPolicyAccountKey();
  const door = useWalletDoor();
  const messages = door === 'open' ? kept : [];

  useEffect(() => {
    if (door !== 'no wallet' || kept.length === 0) return;
    lookAtStoredWallet().then(
      ({ id }) => {
        if (id === null) closeKept();
      },
      (error: unknown) =>
        logger.error('The messages stay: the storage could not be read', {
          error: error instanceof Error ? error.name : 'unknown',
        })
    );
  }, [door, kept, closeKept]);

  /** What to add while what the message is about belongs elsewhere. */
  function additionTo(message: KeptMessage) {
    if ('limitsOf' in message) {
      return message.limitsOf === accountKey ? null : LIMITS_OF_ANOTHER_ACCOUNT;
    }
    return message.sentFrom === shown ? null : outcomeUnknownText.elsewhere;
  }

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
            {messages.map((kept, index) => (
              <Stack key={kept.txids.at(-1) ?? index} gap="space.01" textStyle="label.02">
                <span>{kept.message}</span>
                {kept.txids.length > 0 && (
                  <styled.span overflowWrap="anywhere">{kept.txids.at(-1)}</styled.span>
                )}
                {additionTo(kept) && <span>{additionTo(kept)}</span>}
              </Stack>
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
