import { useState } from 'react';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { Flex, styled } from 'leather-styles/jsx';

import { Button, Callout } from '@leather.io/ui';

import { isLastTryTurnedDown, isOutcomeUnknown } from '@shared/cat21/outcome-unknown';
import type { OwnSendLine } from '@shared/cat21/own-send-lines';
import { SendRefusedError } from '@shared/cat21/send-refusals';

import { displayTimeOfTry } from '@app/common/date-utils';
import { useToast } from '@app/features/toasts/use-toast';
import { useOpenSends } from '@app/query/bitcoin/transaction/use-own-sends';

type UnclearLine = Extract<OwnSendLine, { state: 'unclear' }>;

/** The number changes each minute; a screen reader does not read the line again for it. */
function Minutes({ minutes }: { minutes: number }) {
  return (
    <styled.span aria-live="off">{minutes === 1 ? '1 minute' : `${minutes} minutes`}</styled.span>
  );
}

function UnclearText({ line }: { line: UnclearLine }) {
  const time = displayTimeOfTry(line.at);
  if (line.isFirstWaiting) {
    return (
      <>
        The higher fee from {time} may have been sent. The first transaction is still waiting for a
        block.
      </>
    );
  }
  if (line.canSendAgain) {
    return (
      <>
        The transaction from {time} may have been sent. You can send the same transaction again. It
        can go through only once.
      </>
    );
  }
  if (line.minutes === null) {
    return (
      <>
        The transaction from {time} may have been sent. The wallet could not ask the network. It
        asks again while this page is open.
      </>
    );
  }
  return (
    <>
      The transaction from {time} may have been sent. Wait about <Minutes minutes={line.minutes} />{' '}
      before you send again. If the network does not know it by then, its coins are free again.
    </>
  );
}

function moreText(count: number) {
  return count === 1
    ? '1 more transaction may have been sent.'
    : `${count} more transactions may have been sent.`;
}

interface LineButtonProps {
  children: string;
  isBusy?: boolean;
  onClick(): void;
}
function LineButton({ children, isBusy = false, onClick }: LineButtonProps) {
  return (
    <Button
      variant="outline"
      size="sm"
      fullWidth
      mt="space.03"
      aria-busy={isBusy}
      onClick={onClick}
      disabled={isBusy}
    >
      {children}
    </Button>
  );
}

/**
 * Says on Home which transactions of this wallet are under way or may have been sent, before
 * the button that sends another one. Without such a transaction there is nothing here.
 */
export function OpenSends() {
  const { lines, isUnreadable, readAgain, sendAgain, close } = useOpenSends();
  const toast = useToast();
  /** The transaction that is sent again right now, and the one that was turned down last. */
  const [sendingAgain, setSendingAgain] = useState<string | null>(null);
  const [turnedDown, setTurnedDown] = useState<string | null>(null);

  async function onSendAgain(txid: string) {
    setSendingAgain(txid);
    setTurnedDown(null);
    try {
      await sendAgain(txid);
      toast.success('The transaction was sent.');
    } catch (err) {
      // Everything else says that it may have been sent, and so does the line.
      const isTold = isOutcomeUnknown(err) || err instanceof SendRefusedError;
      if (isLastTryTurnedDown(err) || !isTold) setTurnedDown(txid);
    } finally {
      setSendingAgain(null);
      readAgain();
    }
  }

  async function onClose(txid: string) {
    try {
      await close(txid);
    } finally {
      readAgain();
    }
  }

  if (isUnreadable) {
    return (
      <Callout variant="warning" data-testid={HomePageSelectors.OpenSends}>
        The wallet could not check whether an earlier transaction was sent.
        <LineButton onClick={readAgain}>Try again</LineButton>
      </Callout>
    );
  }

  const freed = lines.filter(line => line.state === 'freed');
  const [newest, ...others] = lines.filter(line => line.state !== 'freed');
  const more = others.filter(line => line.state === 'unclear').length;
  if (lines.length === 0) return null;

  return (
    <Flex direction="column" gap="space.03" data-testid={HomePageSelectors.OpenSends}>
      {newest?.state === 'sending' && (
        <Callout variant="info">
          A transaction is being sent.
          {more > 0 && <> {moreText(more)}</>}
        </Callout>
      )}
      {newest?.state === 'unclear' && (
        <Callout variant="warning">
          {turnedDown === newest.txid && (
            <styled.p mb="space.02">
              The network did not take the transaction this time. It may still have been sent
              earlier.
            </styled.p>
          )}
          <UnclearText line={newest} />
          {more > 0 && <> {moreText(more)}</>}
          {newest.canSendAgain && (
            <LineButton
              isBusy={sendingAgain === newest.txid}
              onClick={() => void onSendAgain(newest.txid)}
            >
              Send again
            </LineButton>
          )}
        </Callout>
      )}
      {freed.map(({ txid, at }) => (
        <Callout key={txid} variant="warning">
          The network does not know the transaction from {displayTimeOfTry(at)}. Its coins can be
          used again.
          <LineButton onClick={() => void onClose(txid)}>Close</LineButton>
        </Callout>
      ))}
    </Flex>
  );
}
