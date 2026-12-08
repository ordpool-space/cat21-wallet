import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Flex, HStack, Stack, styled } from 'leather-styles/jsx';

import { Button, Callout } from '@leather.io/ui';

import { LoadingSpinner } from '@app/components/loading-spinner';
import type { CurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
import type { CoinSetState } from '@app/query/bitcoin/utxos/utxos.hooks';

// Scheme and host of a URL, then its path and query: no space, and parentheses
// only in balanced pairs (a descriptor such as `wpkh(xpub...)`), so the
// parenthesis that closes the text around the URL stays.
const urlWithPath = /(https?:\/\/[^/\s()]+)(?:[^\s()]|\([^\s()]*\))*/gu;

/** The read's error message with every URL cut to its host: the path names the account (its descriptor or an address). */
function readFailureReason(errorMessage: string): string {
  return errorMessage.replace(urlWithPath, '$1');
}

type NotKnownBtcBalance = Exclude<CurrentBtcBalance | CoinSetState, { state: 'known' }>;

const noticeCopy = {
  balance: {
    title: 'Balance unknown',
    body: 'The wallet could not read this account’s balance, so sending waits until it loads.',
  },
  coins: {
    title: 'Coins unknown',
    body: 'The wallet could not read this account’s coins, so sending waits until they load.',
  },
};

interface BtcBalanceNotKnownProps {
  balance: NotKnownBtcBalance;
  /** What could not be read: the balance (the send limit) or the coins (what a transaction spends). */
  subject: 'balance' | 'coins';
  /** A site's request is answered with a rejection here; a wallet screen has nothing to reject. */
  onReject?(): void;
}

/**
 * What a screen that spends bitcoin shows instead of its form while the
 * account balance or its coins are not known: a spinner while they load, and
 * once the read has failed, a notice that sending waits for them. The form
 * needs a real balance for its send limit and real coins to spend, so it is
 * not rendered without them. The notice names the reason the read failed,
 * and "Try again" is busy while a new read runs.
 */
export function BtcBalanceNotKnown({ balance, subject, onReject }: BtcBalanceNotKnownProps) {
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
        title={noticeCopy[subject].title}
        width="100%"
        data-testid={SendCryptoAssetSelectors.BtcBalanceUnknown}
      >
        {noticeCopy[subject].body}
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
      <HStack gap="space.03">
        {onReject && (
          <Button
            size="sm"
            variant="outline"
            data-testid={SendCryptoAssetSelectors.BtcBalanceReject}
            onClick={() => onReject()}
          >
            Reject
          </Button>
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
      </HStack>
    </Stack>
  );
}
