import { Suspense, lazy, useMemo } from 'react';

import { Box, HStack, Stack, styled } from 'leather-styles/jsx';

import type { SupportedBlockchains } from '@leather.io/models';
import { BitcoinIcon, Button, Callout } from '@leather.io/ui';

import { usePlatformInfo } from '@app/common/hooks/use-platform-info';

import { LedgerWrapper } from '../../components/ledger-wrapper';

const PluggingInLedgerCableAnimation = lazy(
  () => import('../../animations/plugging-in-cable.lottie')
);

/* HACK -- Cat21: the button connects for bitcoin. */

interface ConnectLedgerProps {
  chain?: SupportedBlockchains;
  awaitingLedgerConnection?: boolean;
  warning?: React.ReactNode;
  onConnectLedger?(): void;
  connectBitcoin?(): void;
}

export function ConnectLedger(props: ConnectLedgerProps) {
  const { onConnectLedger, warning, awaitingLedgerConnection, connectBitcoin, chain } = props;

  const { isWindows } = usePlatformInfo();

  const showBitcoinConnectButton = useMemo(() => {
    return chain === 'bitcoin' || !!connectBitcoin;
  }, [chain, connectBitcoin]);

  const instructions = useMemo(() => {
    return [
      '1. Connect & unlock your Ledger',
      `2. Open${showBitcoinConnectButton ? ' Bitcoin' : ''} app`,
      '3. Click the button below',
    ];
  }, [showBitcoinConnectButton]);

  return (
    <LedgerWrapper>
      <Box position="relative" width="100%" minHeight="220px">
        <Suspense fallback={null}>
          {<PluggingInLedgerCableAnimation position="absolute" top="-20px" />}
        </Suspense>
      </Box>

      <Stack gap="space.04" justifyItems="flex-start" textAlign="start" pb="space.06">
        <Stack gap="space.01" mb="space.02">
          {instructions.map((instruction, index) => (
            <styled.span textStyle="body.01" key={index}>
              {instruction}
            </styled.span>
          ))}
        </Stack>
        <HStack>
          {showBitcoinConnectButton && (
            <Button
              onClick={onConnectLedger || connectBitcoin}
              aria-busy={awaitingLedgerConnection}
            >
              <HStack gap="space.01">
                <BitcoinIcon color="ink.background-primary" />
                <styled.span textStyle="label.02">Connect Bitcoin</styled.span>
              </HStack>
            </Button>
          )}
        </HStack>
      </Stack>
      {warning && (
        <Box mb="space.04" mx="space.06">
          {warning}
        </Box>
      )}

      {isWindows && (
        <Callout variant="warning" mb="space.06" mx="space.06" textAlign="left">
          If you're experiencing problems connecting your Ledger, try updating the firmware to the
          latest version in Ledger Live.
        </Callout>
      )}
    </LedgerWrapper>
  );
}
