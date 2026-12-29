/* HACK -- Cat21: the row of a balance that could not be read. Upstream:
import { BtcAvatarIcon } from '@leather.io/ui';
*/
import { Box, Flex, styled } from 'leather-styles/jsx';

import type { AccountId } from '@leather.io/models';
/* HACK -- Cat21: the value in dollars can be missing (`PricedBtcBalance`). Upstream:
import type { AccountQuotedBtcBalance } from '@leather.io/services';
*/
import { BtcAvatarIcon, ItemLayout } from '@leather.io/ui';

import { failedReadReason } from '@app/components/balance/balance-not-known-line';
import { useBtcAccountBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
import type { PricedBtcBalance } from '@app/query/bitcoin/balance/btc-balance.query';
import { useRetryHomeBalances } from '@app/query/common/account-balance/use-retry-home-balances';

/* HACK -- Cat21: the Bitcoin row says why its balance is unknown (below). Upstream:
import { CryptoAssetItemError } from '../crypto-asset-item/crypto-asset-item-error';
*/
import { CryptoAssetItemPlaceholder } from '../crypto-asset-item/crypto-asset-item-placeholder';

interface BtcAssetItemBalanceLoaderProps {
  accountId: AccountId;
  children(
    // HACK -- Cat21: upstream: balance: AccountQuotedBtcBalance,
    balance: PricedBtcBalance,
    isLoading: boolean,
    isLoadingAdditionalData: boolean
  ): React.ReactNode;
}
/* HACK -- Cat21: the data-testid prefix of the Bitcoin row's unknown state. */
const btcRowTestIdPrefix = 'btc-row-balance';

export function BtcAssetItemBalanceLoader({ accountId, children }: BtcAssetItemBalanceLoaderProps) {
  const balance = useBtcAccountBalance(accountId);
  /* HACK -- Cat21: "Try again" reads Home's balances again. */
  const retry = useRetryHomeBalances();
  const isLoading = balance.state === 'loading';
  if (isLoading) return <CryptoAssetItemPlaceholder />;
  /* HACK -- Cat21: the Bitcoin row of a balance that could not be read says
     "Balance unknown" with why and "Try again". Upstream:
  if (balance.state === 'error') {
    return (
      <CryptoAssetItemError caption="BTC" icon={<BtcAvatarIcon size="xl" />} title="Bitcoin" />
    );
  }
  */
  if (balance.state === 'error') {
    return (
      <Box my="space.02">
        <ItemLayout
          img={<BtcAvatarIcon size="xl" />}
          titleLeft="Bitcoin"
          captionLeft="BTC"
          titleRight={
            <styled.span
              color="ink.text-subdued"
              textStyle="label.02"
              data-testid={`${btcRowTestIdPrefix}-unknown`}
            >
              Balance unknown
            </styled.span>
          }
        />
        <Flex direction="column" gap="space.01" pl="space.01" pt="space.02">
          <styled.span
            textStyle="caption.02"
            color="ink.text-subdued"
            overflowWrap="anywhere"
            data-testid={`${btcRowTestIdPrefix}-reason`}
          >
            {failedReadReason(balance.errorMessage)}
          </styled.span>
          <styled.button
            type="button"
            alignSelf="flex-start"
            textStyle="label.03"
            textDecoration="underline"
            cursor="pointer"
            aria-busy={retry.isRetrying}
            onClick={() => retry.retry()}
            data-testid={`${btcRowTestIdPrefix}-retry`}
          >
            Try again
          </styled.button>
        </Flex>
      </Box>
    );
  }

  return children(balance.value, isLoading, false);
}
