import { type ReactNode, useState } from 'react';

import { HStack, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { goOnWithoutWallet, startOutcome } from '@shared/storage/start-outcome';

import { reloadWindow } from '@app/common/reload-window';
import {
  noWalletKnownText,
  noWalletKnownTick,
  walletNotMatchingText,
  walletNotReadText,
} from '@app/common/second-copy-texts';

import { RemoveStoppedWallet, SignOutOfDamagedWallet } from './damaged-wallet';
import { PageWithoutState } from './page-without-state';
import { ViewStoredSecretKeys } from './stored-secret-keys';
import { useWholeStoredWallet } from './use-whole-stored-wallet';

const texts = {
  'two-wallets': walletNotMatchingText,
  gone: walletNotMatchingText,
  'gone-copy-not-known': walletNotReadText,
  'damaged-copy-not-known': walletNotReadText,
};
type WithOwnPage = keyof typeof texts;

/** For the other reasons the window shows the page of today, see `stored-state.tsx`. */
export function isWithOwnPage(stop: ReturnType<typeof startOutcome>['stop']): stop is WithOwnPage {
  return stop !== null && Object.hasOwn(texts, stop);
}

/**
 * For a stored wallet that is whole: the person gets to its words before it goes. In place of that
 * `otherwise`, when another wallet is stored than the window stopped for, or when its words cannot
 * be shown.
 */
export function WaysWithWholeWallet({ otherwise }: { otherwise: ReactNode }) {
  const wallet = useWholeStoredWallet();
  if (wallet === 'reading') return null;
  const isMeant = wallet !== null && wallet.id === startOutcome().walletId;
  if (!isMeant || (!wallet.secretKeys && !wallet.isLedger)) return otherwise;
  return (
    <>
      {wallet.secretKeys && <ViewStoredSecretKeys {...wallet.secretKeys} />}
      <RemoveStoppedWallet
        walletId={wallet.id}
        walletType={wallet.isLedger ? 'ledger' : 'software'}
      />
    </>
  );
}

/** The page of a window that stopped beside a stored wallet and its second copy. */
export function StoppedStart({ because }: { because: WithOwnPage }) {
  return (
    <PageWithoutState data-testid={`stored-wallet-${because}`} text={texts[because]}>
      {because === 'damaged-copy-not-known' ? (
        <SignOutOfDamagedWallet />
      ) : (
        <WaysWithWholeWallet otherwise={<Button onClick={reloadWindow}>Reload</Button>} />
      )}
    </PageWithoutState>
  );
}

/**
 * No wallet is stored, nothing says why, and its second copy gives no answer. The tick is stored
 * nowhere: the next window asks again, unless a wallet was made.
 */
export function NoWalletKnownPage() {
  const [isTicked, setIsTicked] = useState(false);
  return (
    <PageWithoutState data-testid="stored-wallet-copy-not-known" text={noWalletKnownText}>
      <styled.label maxWidth="400px">
        <HStack gap="space.03">
          <input
            type="checkbox"
            data-testid="no-wallet-here-tick"
            checked={isTicked}
            onChange={event => setIsTicked(event.target.checked)}
          />
          <styled.span textStyle="caption.01">{noWalletKnownTick}</styled.span>
        </HStack>
      </styled.label>
      <Button data-testid="no-wallet-here-go-on" disabled={!isTicked} onClick={goOnWithoutWallet}>
        Create or restore a wallet
      </Button>
    </PageWithoutState>
  );
}
