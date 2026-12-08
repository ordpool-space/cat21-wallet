import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Flex, Stack, styled } from 'leather-styles/jsx';

import { Button, Callout } from '@leather.io/ui';

import { LoadingSpinner } from '@app/components/loading-spinner';
import type { CurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';

// Scheme and host of a URL, then its path and query: no space, and parentheses
// only in balanced pairs (a descriptor such as `wpkh(xpub...)`), so the
// parenthesis that closes the text around the URL stays.
const urlWithPath = /(https?:\/\/[^/\s()]+)(?:[^\s()]|\([^\s()]*\))*/gu;

/** The read's error message with every URL cut to its host: the path names the account (its descriptor or an address). */
function readFailureReason(errorMessage: string): string {
  return errorMessage.replace(urlWithPath, '$1');
}

type NotKnownBtcBalance = Exclude<CurrentBtcBalance, { state: 'known' }>;

interface BtcBalanceNotKnownProps {
  balance: NotKnownBtcBalance;
}

/**
 * What a screen that spends bitcoin shows instead of its form while the
 * account balance is not known: a spinner while it loads, and once the read
 * has failed, a notice that sending waits for the balance. The form needs a
 * real balance for its send limit, so it is not rendered without one. The
 * notice names the reason the read failed, and "Try again" is busy while a
 * new read runs.
 */
export function BtcBalanceNotKnown({ balance }: BtcBalanceNotKnownProps) {
  if (balance.state === 'loading') {
    return (
      <Flex
        py="108px"
        justifyContent="center"
        alignItems="center"
        width="100%"
        data-testid={SendCryptoAssetSelectors.BtcBalanceLoading}
      >
        <LoadingSpinner />
      </Flex>
    );
  }
  return (
    <Stack gap="space.04" alignItems="center" width="100%">
      <Callout
        variant="error"
        title="Balance unknown"
        width="100%"
        data-testid={SendCryptoAssetSelectors.BtcBalanceUnknown}
      >
        The wallet could not read this account’s balance, so sending waits until it loads.
      </Callout>
      {balance.errorMessage && (
        <styled.span
          textStyle="caption.02"
          color="ink.text-subdued"
          px="space.05"
          overflowWrap="anywhere"
          data-testid={SendCryptoAssetSelectors.BtcBalanceUnknownReason}
        >
          Reason: {readFailureReason(balance.errorMessage)}
        </styled.span>
      )}
      <Button
        size="sm"
        variant="outline"
        aria-busy={balance.isRetrying}
        data-testid={SendCryptoAssetSelectors.BtcBalanceRetry}
        onClick={() => balance.retry()}
      >
        Try again
      </Button>
    </Stack>
  );
}
