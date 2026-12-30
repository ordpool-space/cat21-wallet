import { InboxIcon, PaperPlaneIcon } from '@leather.io/ui';

// HACK -- Cat21: the captions name what this wallet sends and receives.
import { sendAndReceiveTexts } from '@shared/send-and-receive-texts';

import { ActionDrawer } from './action-drawer';
import { ActionDrawerButton } from './action-drawer-button';

interface TransferSheetProps {
  onSend(): void;
  onReceive(): void;
  onClose(): void;
  isShowing: boolean;
}

export function TransferSheet({ onSend, onReceive, onClose, isShowing }: TransferSheetProps) {
  return (
    <ActionDrawer onClose={onClose} isShowing={isShowing}>
      <ActionDrawerButton
        title="Send"
        onClick={onSend}
        /* HACK -- Cat21: Upstream:
        caption="Send tokens to another wallet"
        */
        caption={sendAndReceiveTexts.send}
        icon={<PaperPlaneIcon />}
      />

      <ActionDrawerButton
        icon={<InboxIcon />}
        onClick={onReceive}
        title="Receive"
        /* HACK -- Cat21: Upstream:
        caption="Receive tokens or NTFs from others"
        */
        caption={sendAndReceiveTexts.receive}
      />
    </ActionDrawer>
  );
}
