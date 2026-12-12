import { css } from 'leather-styles/css';
import { Stack } from 'leather-styles/jsx';

import { StxAvatarIcon } from '@leather.io/ui';

import { stacksSwitchedOff } from '@shared/stacks-switched-off';

import { copyToClipboard } from '@app/common/utils/copy-to-clipboard';
import { useToast } from '@app/features/toasts/use-toast';

import { receiveTabStyle } from '../receive-dialog';
import { ReceiveItem } from './receive-item';

interface ReceiveCollectiblesProps {
  stxAddress: string;
  onClickQrStacksNft(): void;
}
export function ReceiveCollectibles({ stxAddress, onClickQrStacksNft }: ReceiveCollectiblesProps) {
  const toast = useToast();
  return (
    <Stack className={css(receiveTabStyle)}>
      {/* HACK -- Cat21: Stacks off in cat21-wallet. No Stacks address to
          receive NFTs on. */}
      {!stacksSwitchedOff && (
        <ReceiveItem
          address={stxAddress}
          icon={<StxAvatarIcon />}
          onCopyAddress={async () => {
            await copyToClipboard(stxAddress);
            toast.success('Copied to clipboard!');
          }}
          onClickQrCode={onClickQrStacksNft}
          title="Stacks NFT"
        />
      )}
    </Stack>
  );
}
