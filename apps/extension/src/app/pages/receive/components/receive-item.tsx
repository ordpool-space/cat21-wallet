import { styled } from 'leather-styles/jsx';

import { CopyIcon, IconButton, ItemLayoutWithButtons, Pressable, QrCodeIcon } from '@leather.io/ui';
import { truncateMiddle } from '@leather.io/utils';

interface ReceiveItemProps {
  address?: string;
  dataTestId?: string;
  icon: React.ReactNode;
  onCopyAddress(): void;
  onClickQrCode?(): void;
  title: string;
  /** HACK -- Cat21: small under the title: what the address is for, or its kind. */
  note?: string;
}
export function ReceiveItem({
  address,
  dataTestId,
  icon,
  onCopyAddress,
  onClickQrCode,
  title,
  note,
}: ReceiveItemProps) {
  if (!address) return null;
  return (
    // HACK -- Cat21: a button centres its text, and a note can be wider than its title.
    <Pressable my="space.02" textAlign="left" width="100%">
      <ItemLayoutWithButtons
        img={icon}
        // HACK -- Cat21: see `note`. Upstream: title={title}
        title={
          <>
            {title}
            {note && (
              <styled.span display="block" textStyle="caption.01" color="ink.text-subdued">
                {note}
              </styled.span>
            )}
          </>
        }
        caption={truncateMiddle(address, 6)}
        buttons={
          <>
            <IconButton icon={<CopyIcon />} onClick={onCopyAddress} />
            {onClickQrCode && (
              <IconButton
                data-testid={dataTestId}
                icon={<QrCodeIcon />}
                ml="space.02"
                onClick={onClickQrCode}
              />
            )}
          </>
        }
      />
    </Pressable>
  );
}
