import { type ReactNode, useSyncExternalStore } from 'react';

import { Flex, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { stateAtStart, subscribeToStart } from '@shared/storage/wallet-of-window';

import { reloadWindow } from '@app/common/reload-window';
import { ThemeSwitcherProvider } from '@app/common/theme-provider';
import { stateUnreadableText } from '@app/common/wallet-change-texts';

/** Stands in front of every page: without the stored state none of them can say what is true. */
export function StoredState({ children }: { children: ReactNode }) {
  const start = useSyncExternalStore(subscribeToStart, stateAtStart);
  if (start !== 'failed') return children;
  return (
    <ThemeSwitcherProvider>
      <Flex
        alignItems="center"
        bg="ink.background-primary"
        color="ink.text-primary"
        data-testid="stored-state-unreadable"
        flexDirection="column"
        gap="space.05"
        height="100vh"
        justifyContent="center"
        px="space.05"
        width="100%"
      >
        <styled.p maxWidth="400px" role="alert" textStyle="label.02">
          {stateUnreadableText}
        </styled.p>
        <Button onClick={reloadWindow}>Reload</Button>
      </Flex>
    </ThemeSwitcherProvider>
  );
}
