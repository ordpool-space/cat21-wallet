import { useState } from 'react';

import { SignatureData } from '@stacks/connect-jwt';

import { logger } from '@shared/logger';
import { UnsignedMessage } from '@shared/signature/signature-types';
import { analytics } from '@shared/utils/analytics';

// HACK -- Cat21: see their uses below.
import { signWhileUnlocked } from '@app/common/assert-signing-own-wallet';
import { useSignedFor } from '@app/common/made-for';
import { whyNotSigned } from '@app/common/nothing-signed';
import { useWalletType } from '@app/common/use-wallet-type';
import { useLedgerNavigate } from '@app/features/ledger/hooks/use-ledger-navigate';
import {
  improveUxWithShortDelayAsStacksSigningIsSoFast,
  useMessageSignerStacksSoftwareWallet,
} from '@app/features/stacks-message-signer/stacks-message-signing.utils';
import { useToast } from '@app/features/toasts/use-toast';

import { listenForStacksMessageSigning } from '../ledger/flows/stacks-message-signing/stacks-message-signing-event-listeners';

interface SignStacksMessageProps {
  onSignMessageCompleted(messageSignature: SignatureData): void;
  onSignMessageCancelled(): void;
}
export function useSignStacksMessage({
  onSignMessageCompleted,
  onSignMessageCancelled,
}: SignStacksMessageProps) {
  const signSoftwareWalletMessage = useMessageSignerStacksSoftwareWallet();
  // HACK -- Cat21: see its use below.
  const signedFor = useSignedFor();
  const toast = useToast();

  const { whenWallet } = useWalletType();
  const ledgerNavigate = useLedgerNavigate();

  const [isLoading, setIsLoading] = useState(false);

  const signMessage = whenWallet({
    async software(unsignedMessage: UnsignedMessage) {
      setIsLoading(true);
      analytics.track('request_signature_sign', { type: 'software' });

      /* HACK -- Cat21: a locked wallet signs nothing, and says so. Upstream:
      const messageSignature = signSoftwareWalletMessage(unsignedMessage);
      */
      let messageSignature: ReturnType<typeof signSoftwareWalletMessage>;
      try {
        messageSignature = await signWhileUnlocked(signedFor, async () => {
          const signature = signSoftwareWalletMessage(unsignedMessage);
          await improveUxWithShortDelayAsStacksSigningIsSoFast();
          return signature;
        });
      } catch (error) {
        toast.error(whyNotSigned(error).text);
        setIsLoading(false);
        return;
      }

      if (!messageSignature) {
        logger.error('Cannot sign message, no account in state');
        analytics.track('request_signature_cannot_sign_message_no_account');
        return;
      }
      /* HACK -- Cat21: before the check above. Upstream:
      await improveUxWithShortDelayAsStacksSigningIsSoFast();
      */
      setIsLoading(false);

      onSignMessageCompleted(messageSignature);
    },

    async ledger(unsignedMessage: UnsignedMessage) {
      analytics.track('request_signature_sign', { type: 'ledger' });
      void ledgerNavigate.toConnectAndSignMessageStep(unsignedMessage);
      try {
        const messageSignature = await listenForStacksMessageSigning(unsignedMessage);
        onSignMessageCompleted(messageSignature);
      } catch {
        onSignMessageCancelled();
      }
    },
  });

  return { isLoading, signMessage };
}
