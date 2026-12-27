import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { css } from 'leather-styles/css';
import { Stack } from 'leather-styles/jsx';

import { BtcAvatarIcon, StxAvatarIcon } from '@leather.io/ui';

import { stacksSwitchedOff } from '@shared/stacks-switched-off';

import { copyToClipboard } from '@app/common/utils/copy-to-clipboard';
import { useToast } from '@app/features/toasts/use-toast';

import { receiveTabStyle } from '../receive-dialog';
import { ReceiveItem } from './receive-item';

interface ReceiveTokensProps {
  btcAddressNativeSegwit: string;
  btcAddressTaproot: string;
  stxAddress: string;
  onClickQrBtc(): void;
  onClickQrBtcTaproot(): void;
  onClickQrStx(): void;
}
export function ReceiveTokens({
  btcAddressNativeSegwit,
  btcAddressTaproot,
  stxAddress,
  onClickQrBtc,
  onClickQrBtcTaproot,
  onClickQrStx,
}: ReceiveTokensProps) {
  const toast = useToast();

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
      {/* HACK -- Cat21: Stacks off in cat21-wallet. No Stacks address to
          receive on, and no SIP-10 rows: nothing here asks ALEX for tokens. */}
      {!stacksSwitchedOff && (
        <ReceiveItem
          address={stxAddress}
          icon={<StxAvatarIcon size="xl" />}
          dataTestId={HomePageSelectors.ReceiveStxQrCodeBtn}
          onCopyAddress={async () => {
            await copyToClipboard(stxAddress);
            toast.success('Copied to clipboard!');
          }}
          onClickQrCode={onClickQrStx}
          title="Stacks (STX)"
        />
      )}
    </Stack>
  );
}
