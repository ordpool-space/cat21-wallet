import { useLocation } from 'react-router';

import { Flex, HStack, Stack } from 'leather-styles/jsx';

import { CheckmarkIcon, CopyIcon, ExternalLinkIcon } from '@leather.io/ui';

import { analytics } from '@shared/utils/analytics';

import { useBitcoinExplorerLink } from '@app/common/hooks/use-bitcoin-explorer-link';
import { useClipboard } from '@app/common/hooks/use-copy-to-clipboard';
import {
  InfoCardAssetValue,
  InfoCardBtn,
  InfoCardFooter,
  InfoCardRow,
} from '@app/components/info-card/info-card';
import { Card } from '@app/components/layout';
import { useToast } from '@app/features/toasts/use-toast';
// HACK -- Cat21: see its use below.
import { useSendOutcome } from '@app/routes/hooks/use-send-outcome';
import { LateResult } from '@app/routes/late-result';

export function RpcSignPsbtSummary() {
  const { state } = useLocation();
  const { handleOpenBitcoinTxLink: handleOpenTxLink } = useBitcoinExplorerLink();

  const toast = useToast();

  const { fee, sendingValue, totalSpend, txId, txFiatValue, txFiatValueSymbol, txLink, txValue } =
    state;

  const { onCopy } = useClipboard(txId);

  // HACK -- Cat21: the send was over once its own page was gone.
  if (useSendOutcome().outcome === 'late') return <LateResult />;

  function onClickLink() {
    analytics.track('view_rpc_sign_and_broadcast_psbt_confirmation', { symbol: 'BTC' });
    handleOpenTxLink(txLink);
  }

  function onClickCopy() {
    onCopy();
    toast.success('ID copied!');
  }

  return (
    <Flex alignItems="center" flexDirection="column" p="space.05" width="100%">
      <Card>
        {/* HACK -- Cat21: an amount the wallet cannot name for sure is left out. */}
        {txValue ? (
          <InfoCardAssetValue
            fiatSymbol={txFiatValueSymbol}
            fiatValue={txFiatValue}
            icon={<CheckmarkIcon height={36} width={36} />}
            mb="space.05"
            value={txValue}
          />
        ) : (
          <Flex justifyContent="center" mb="space.05" py="space.05" width="100%">
            <CheckmarkIcon height={36} width={36} />
          </Flex>
        )}
        <Stack pb="space.06" width="100%">
          {/* HACK -- Cat21: an amount that does not fit beside its label stands below it. Upstream:
          <InfoCardRow title="Total spend" value={totalSpend} />
          <InfoCardRow title="Sending" value={sendingValue} />
          <InfoCardRow title="Fee" value={fee} /> */}
          {totalSpend && (
            <InfoCardRow title="Total spend" isValueBelowWhenWide value={totalSpend} />
          )}
          {sendingValue && (
            <InfoCardRow title="Sending" isValueBelowWhenWide value={sendingValue} />
          )}
          {fee && <InfoCardRow title="Fee" isValueBelowWhenWide value={fee} />}
        </Stack>
        <InfoCardFooter>
          <HStack gap="space.04" width="100%">
            <InfoCardBtn icon={ExternalLinkIcon} label="View details" onClick={onClickLink} />
            <InfoCardBtn icon={CopyIcon} label="Copy ID" onClick={onClickCopy} />
          </HStack>
        </InfoCardFooter>
      </Card>
    </Flex>
  );
}
