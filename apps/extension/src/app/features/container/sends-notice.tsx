import { useSyncExternalStore } from 'react';

import { Flex, Stack, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { outcomeUnknownText } from '@shared/cat21/outcome-unknown';

import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import { type SendOfWindow, sendsOfWindow, subscribeToSends } from '@app/common/sends-of-window';
import { useToast } from '@app/features/toasts/use-toast';

export function useSendsOfWindow() {
  return useSyncExternalStore(subscribeToSends, sendsOfWindow);
}

function Txid({ txid }: { txid: string }) {
  const { onCopy } = useClipboard(txid);
  const toast = useToast();
  function onClickCopy() {
    onCopy();
    toast.success('ID copied!');
  }
  return (
    <Flex alignItems="center" gap="space.03">
      <styled.p flexGrow={1} textStyle="caption.01" wordBreak="break-all">
        {txid}
      </styled.p>
      <Button flexShrink={0} size="sm" variant="outline" onClick={onClickCopy}>
        Copy ID
      </Button>
    </Flex>
  );
}

function Txids({ sends }: { sends: readonly SendOfWindow[] }) {
  return sends.map(({ txid }) => <Txid key={txid} txid={txid} />);
}

/** What became of the transactions of this window, those that may be out first. */
export function SendsNotice() {
  const sends = useSendsOfWindow();
  const unclear = sends.filter(({ outcome }) => outcome === 'unclear');
  const sent = sends.filter(({ outcome }) => outcome === 'sent');

  return (
    <>
      {unclear.length > 0 && (
        <Stack gap="space.02">
          <styled.p textStyle="label.02">{outcomeUnknownText.title}</styled.p>
          <styled.p textStyle="label.02">{outcomeUnknownText.body}</styled.p>
          <Txids sends={unclear} />
        </Stack>
      )}
      {sent.length > 0 && (
        <Stack gap="space.02">
          {/* The word of the page after a send. */}
          <styled.p textStyle="label.02">Sent</styled.p>
          <Txids sends={sent} />
        </Stack>
      )}
    </>
  );
}
