import { type ReactNode, useSyncExternalStore } from 'react';

import { Button } from '@leather.io/ui';

import { hasSecondCopy } from '@shared/storage/second-copy-switch';
import { startOutcome, subscribeToStartOutcome } from '@shared/storage/start-outcome';
import { stateAtStart, subscribeToStart } from '@shared/storage/wallet-of-window';

import { reloadWindow } from '@app/common/reload-window';
import { stateUnreadableText, walletDamagedText } from '@app/common/wallet-change-texts';

import { SignOutOfDamagedWallet } from './damaged-wallet';
import { PageWithoutState } from './page-without-state';
import {
  NoWalletKnownPage,
  StoppedStart,
  WaysWithWholeWallet,
  isWithOwnPage,
} from './stopped-start';
import { StoredSecretKeys } from './stored-secret-keys';

/** Stands in front of every page: without the stored state none of them can say what is true. */
export function StoredState({ children }: { children: ReactNode }) {
  const start = useSyncExternalStore(subscribeToStart, stateAtStart);
  const { stop } = useSyncExternalStore(subscribeToStartOutcome, startOutcome);
  // The window waits for the answer before it takes over the state.
  if (stop === 'copy-not-known') return <NoWalletKnownPage />;
  if (start !== 'failed' && start !== 'damaged') return children;
  if (isWithOwnPage(stop)) return <StoppedStart because={stop} />;
  const isDamaged = start === 'damaged';
  return (
    <PageWithoutState
      data-testid={isDamaged ? 'stored-wallet-damaged' : 'stored-state-unreadable'}
      text={isDamaged ? walletDamagedText : stateUnreadableText}
    >
      <Button onClick={reloadWindow}>Reload</Button>
      {isDamaged && <SignOutOfDamagedWallet />}
      {/* The start read a whole wallet, so its notes are what nobody can read. */}
      {stop === 'unreadable' && <WaysWithWholeWallet otherwise={null} />}
      {/* It read nothing. What can be read now is only shown. */}
      {!isDamaged && stop !== 'unreadable' && hasSecondCopy && <StoredSecretKeys />}
    </PageWithoutState>
  );
}
