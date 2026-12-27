import { useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router';

import { EndOfRequestSelectors } from '@tests/selectors/requests.selectors';
import { Box } from 'leather-styles/jsx';

import { truncateMiddle } from '@leather.io/utils';

import { closeWindow } from '@shared/utils';

import { Disclaimer } from '@app/components/disclaimer';
import { NoFeesWarningRow } from '@app/components/no-fees-warning-row';
import { PopupHeader } from '@app/features/container/headers/popup.header';
import { MessagePreviewBox } from '@app/features/message-signer/message-preview-box';
import { MessageSigningRequestLayout } from '@app/features/message-signer/message-signing-request.layout';
// HACK -- Cat21: names the network when it is not mainnet.
import { PsbtRequestNetwork } from '@app/features/psbt-signer/psbt-request-network';
// HACK -- Cat21: "Sign" waits until the whole message was in the window.
import { EndOfShown, scrollToSee } from '@app/features/shown-fee/end-of-shown';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';
import { useSeen } from '@app/features/shown-fee/use-seen';
import { AccountGate } from '@app/routes/account-gate';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { MessageSigningHeader } from '../../features/message-signer/message-signing-header';
import { SignMessageActions } from '../../features/message-signer/stacks-sign-message-action';
import { useSignBip322Message } from './use-sign-bip322-message';

// Imported dynamically
// ts-unused-exports:disable-next-line
export function RpcSignBip322MessageRoute() {
  return (
    <AccountGate>
      <RpcSignBip322Message />
    </AccountGate>
  );
}

function RpcSignBip322Message() {
  const {
    origin,
    message,
    address,
    isLoading: signBip322MessageIsLoading,
    onUserApproveBip322MessageSigningRequest,
    onUserRejectBip322MessageSigningRequest,
  } = useSignBip322Message();

  const location = useLocation();
  const { chain } = useCurrentNetwork();

  const [isLoading, setIsLoading] = useState(false);

  // if user has wentBack need to stop button loading so they can retry
  useEffect(() => {
    if (location?.state?.wentBack) {
      setIsLoading(false);
    } else {
      setIsLoading(signBip322MessageIsLoading);
    }
  }, [location, signBip322MessageIsLoading, isLoading, setIsLoading]);

  // HACK -- Cat21: what is signed, for whom and with which address.
  const shown = textOfShown([origin, message, address]);
  const { setEnd, isSeen } = useSeen(shown);

  if (origin === null) {
    closeWindow();
    throw new Error('Origin is null');
  }

  return (
    <>
      <Outlet />
      {/* HACK -- Cat21: no balance, so no server hears of an address before "Sign". Upstream:
      <PopupHeader showSwitchAccount balance="all" /> */}
      <PopupHeader showSwitchAccount />
      <MessageSigningRequestLayout>
        <MessageSigningHeader
          origin={origin}
          additionalText={`. This message is signed by ${truncateMiddle(address)}`}
        />
        {/* HACK -- Cat21: upstream names no network. */}
        <PsbtRequestNetwork />
        <MessagePreviewBox message={message} />
        {/* HACK -- Cat21: with the end of what has to be seen, right above the buttons. */}
        <Box position="relative">
          <NoFeesWarningRow chainId={chain.stacks.chainId} />
          <EndOfShown end={setEnd} bottom={0} data-testid={EndOfRequestSelectors.SignMessage} />
        </Box>
        <SignMessageActions
          isLoading={isLoading}
          // HACK -- Cat21: see `ApproveButton`.
          shown={shown}
          toSee={isSeen ? null : scrollToSee.request}
          onSignMessage={() => onUserApproveBip322MessageSigningRequest()}
          onSignMessageCancel={() => onUserRejectBip322MessageSigningRequest()}
        />
        <hr />
        <Disclaimer
          disclaimerText="By signing this message, you prove that you own this address"
          mb="space.05"
        />
      </MessageSigningRequestLayout>
    </>
  );
}
