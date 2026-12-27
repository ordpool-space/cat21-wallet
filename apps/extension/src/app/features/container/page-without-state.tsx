import type { ReactNode } from 'react';

import { Flex, styled } from 'leather-styles/jsx';

import { ThemeSwitcherProvider } from '@app/common/theme-provider';

interface PageWithoutStateProps {
  'data-testid': string;
  text: string;
  children: ReactNode;
}
/** In place of every other page, while the window has no state. */
export function PageWithoutState({ 'data-testid': testId, text, children }: PageWithoutStateProps) {
  return (
    <ThemeSwitcherProvider>
      <Flex
        alignItems="center"
        bg="ink.background-primary"
        color="ink.text-primary"
        data-testid={testId}
        flexDirection="column"
        gap="space.05"
        // It scrolls when the words stand on it.
        minHeight="100vh"
        justifyContent="center"
        px="space.05"
        py="space.05"
        width="100%"
      >
        <styled.p maxWidth="400px" role="alert" textStyle="label.02">
          {text}
        </styled.p>
        {children}
      </Flex>
    </ThemeSwitcherProvider>
  );
}
