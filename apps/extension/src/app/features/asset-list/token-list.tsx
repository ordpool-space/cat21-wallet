import { Stack } from 'leather-styles/jsx';

import { BitcoinFilledCircleIcon, BtcAvatarIcon } from '@leather.io/ui';
import type { SerializedCryptoAssetId } from '@leather.io/utils';

import { BtcAssetItemBalanceLoader } from '@app/components/loaders/btc-balance-loader';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useCurrentAccountNativeSegwitPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useHasLedgerKeys } from '@app/store/ledger/ledger.selectors';

import { ConnectLedgerAssetItemFallback } from './_components/connect-ledger-asset-item-fallback';
import { BtcCryptoAssetItem } from './bitcoin/btc-crypto-asset-item/btc-crypto-asset-item';

export type TokenListVariant = 'interactive' | 'read-only';

interface TokenListProps {
  variant?: TokenListVariant;
  onSelectAsset?(assetId: SerializedCryptoAssetId): void;
}

/* HACK -- Cat21: bitcoin is the only row. */
export function TokenList({ onSelectAsset, variant = 'read-only' }: TokenListProps) {
  const currentAccount = useCurrentAccountId();
  const currentBtcNativeSegwitAccount = useCurrentAccountNativeSegwitPayer();
  const isLedger = useHasLedgerKeys();

  return (
    <Stack>
      {currentBtcNativeSegwitAccount ? (
        <BtcAssetItemBalanceLoader accountId={currentAccount}>
          {(balance, isLoading, isLoadingAdditionalData) => (
            <BtcCryptoAssetItem
              balance={balance}
              isLoading={isLoading}
              onSelectAsset={onSelectAsset}
              isLoadingAdditionalData={isLoadingAdditionalData}
            />
          )}
        </BtcAssetItemBalanceLoader>
      ) : (
        isLedger && (
          <ConnectLedgerAssetItemFallback
            chain="bitcoin"
            icon={
              <BtcAvatarIcon size="xl" indicator={<BitcoinFilledCircleIcon variant="small" />} />
            }
            symbol="BTC"
            variant={variant}
          />
        )
      )}
    </Stack>
  );
}
