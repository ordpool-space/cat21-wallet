import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { css } from 'leather-styles/css';
import { Stack } from 'leather-styles/jsx';

import { BtcAvatarIcon } from '@leather.io/ui';

import { copyToClipboard } from '@app/common/utils/copy-to-clipboard';
import { useToast } from '@app/features/toasts/use-toast';
import { useZeroIndexTaprootAddress } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';
import { useCurrentAccountNativeSegwitAddressIndexZero } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';

import { receiveTabStyle } from '../receive-dialog';
import { ReceiveItem } from './receive-item';

interface ReceiveTokensProps {
  onClickQrBtc(): void;
  onClickQrBtcTaproot(): void;
}
export function ReceiveTokens({ onClickQrBtc, onClickQrBtcTaproot }: ReceiveTokensProps) {
  const toast = useToast();
  const btcAddressNativeSegwit = useCurrentAccountNativeSegwitAddressIndexZero();
  const btcAddressTaproot = useZeroIndexTaprootAddress();

  return (
    <Stack className={css(receiveTabStyle)}>
      <ReceiveItem
        address={btcAddressNativeSegwit}
        icon={<BtcAvatarIcon size="xl" />}
        dataTestId={HomePageSelectors.ReceiveBtcNativeSegwitQrCodeBtn}
        onCopyAddress={async () => {
          await copyToClipboard(btcAddressNativeSegwit);
          toast.success('Copied to clipboard!');
        }}
        onClickQrCode={onClickQrBtc}
        title="Bitcoin (BTC)"
        // HACK -- Cat21: the page "My cats" sends no cat from this address.
        note="For bitcoin only"
      />
      <ReceiveItem
        address={btcAddressTaproot}
        icon={<BtcAvatarIcon size="xl" />}
        dataTestId={HomePageSelectors.ReceiveBtcTaprootQrCodeBtn}
        onCopyAddress={async () => {
          await copyToClipboard(btcAddressTaproot);
          toast.success('Copied to clipboard!');
        }}
        onClickQrCode={onClickQrBtcTaproot}
        // HACK -- Cat21: this address is where cats are received. Upstream:
        // title="Bitcoin Taproot"
        title="CAT-21 cats"
        note="Taproot address"
      />
    </Stack>
  );
}
