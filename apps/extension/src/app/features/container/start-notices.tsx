import { useSyncExternalStore } from 'react';

import { Flex, styled } from 'leather-styles/jsx';

import { CloseIcon, IconButton } from '@leather.io/ui';

import {
  startOutcome,
  subscribeToStartOutcome,
  tellStartOutcome,
} from '@shared/storage/start-outcome';
import { forgetThatItCameBack } from '@shared/storage/start-stored-wallet';
import { ownWalletId } from '@shared/storage/wallet-of-window';

import { useHasKeys } from '@app/common/hooks/auth/use-has-keys';
import { isRequestWindow } from '@app/common/request-window';
import { copyNotReadText, walletCameBackText } from '@app/common/second-copy-texts';

interface StartNoticeProps {
  'data-testid': string;
  text: string;
  onClose(): void;
}
function StartNotice({ 'data-testid': testId, text, onClose }: StartNoticeProps) {
  return (
    <Flex
      role="alert"
      data-testid={testId}
      alignItems="center"
      bg="yellow.background-primary"
      gap="space.03"
      pl="space.05"
      width="100%"
    >
      <styled.p flexGrow={1} py="space.03" textStyle="label.02">
        {text}
      </styled.p>
      <IconButton aria-label="Close" icon={<CloseIcon />} onClick={onClose} />
    </Flex>
  );
}

/**
 * What the start found beside the wallet that opened, above every page while that wallet is the
 * one of the window. The window of a request leaves its place to the request.
 */
export function StartNotices() {
  const outcome = useSyncExternalStore(subscribeToStartOutcome, startOutcome);
  const { hasKeys } = useHasKeys();
  if (!hasKeys || isRequestWindow() || outcome.walletId !== ownWalletId()) return null;
  return (
    <>
      {outcome.hasComeBack && (
        <StartNotice
          data-testid="wallet-came-back"
          text={walletCameBackText}
          onClose={() => {
            tellStartOutcome({ ...outcome, hasComeBack: false });
            void forgetThatItCameBack();
          }}
        />
      )}
      {outcome.isCopyUnread && (
        <StartNotice
          data-testid="wallet-copy-not-read"
          text={copyNotReadText}
          onClose={() => tellStartOutcome({ ...outcome, isCopyUnread: false })}
        />
      )}
    </>
  );
}
