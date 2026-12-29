import type { ReactNode } from 'react';

import { Box, Flex, styled } from 'leather-styles/jsx';

import { InfoCircleIcon } from '@leather.io/ui';

// HACK -- Cat21: the sentence for the payment address.
import { sendAndReceiveTexts } from '@shared/send-and-receive-texts';
import { analytics } from '@shared/utils/analytics';

import { copyToClipboard } from '@app/common/utils/copy-to-clipboard';
import { useToast } from '@app/features/toasts/use-toast';
import { useBackgroundLocationRedirect } from '@app/routes/hooks/use-background-location-redirect';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useZeroIndexTaprootAddress } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';
import { useNativeSegwitAccountIndexAddressIndexZero } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';

import { ReceiveTokensLayout } from './components/receive-tokens.layout';

/**
 * Cats-only disclosure at the one point where the loss is preventable at zero
 * cost: before an asset is ever deposited. The wallet only indexes cats
 * (cat21-ord), so it keeps cats safe but is blind to inscriptions, runes, rare
 * sats and stamps: a coin holding one looks like ordinary spendable Bitcoin and
 * can be spent as fee or change. INFO register: calm, reassurance before risk,
 * names the action. It is NOT a hazard warning (no triangle, no amber, no
 * acknowledgement) — the per-coin taproot dialog is the sharp one; this
 * standing note stays quiet so the two read as different things.
 */
const catsOnlyReceiveNote = (
  <Box>
    <styled.span display="block" textStyle="label.02">
      This wallet only indexes cats
    </styled.span>
    <styled.span display="block" textStyle="caption.01">
      So it can't see inscriptions, runes, rare sats or stamps. Send one of those to this address
      and it could be spent by accident, so keep them in a wallet built for them.
    </styled.span>
  </Box>
);

/**
 * HACK -- Cat21: a paragraph above the note for both pages. The payment address: My cats sends
 * and offers a cat from the Taproot address alone.
 */
const paymentAddressReceiveNote = (
  <styled.span display="block" mb="space.02" textStyle="caption.01">
    {sendAndReceiveTexts.paymentAddress}
  </styled.span>
);

interface ReceiveNotesProps {
  children: ReactNode;
}
/**
 * HACK -- Cat21: the notes above the QR code, a paragraph each. They look like the info Callout
 * and take less height, so that the code and the address below them are in view in a window of
 * 600 px. The icon stands within the first line, and the lines below it use the whole width.
 */
function ReceiveNotes({ children }: ReceiveNotesProps) {
  return (
    <Box px="space.05">
      <Box
        role="status"
        bg="blue.background-secondary"
        color="ink.text-primary"
        px="space.03"
        py="space.02"
      >
        <Flex
          aria-hidden="true"
          alignItems="center"
          float="right"
          height="20px"
          justifyContent="flex-end"
          ml="space.03"
          width="24px"
        >
          <InfoCircleIcon variant="small" />
        </Flex>
        {children}
      </Box>
    </Box>
  );
}

interface ReceiveBtcModalProps {
  type?: 'btc' | 'btc-taproot';
}

export function ReceiveBtcModal({ type = 'btc' }: ReceiveBtcModalProps) {
  useBackgroundLocationRedirect();

  const toast = useToast();

  const currentAccount = useCurrentAccountId();
  const nativeSegwitAddress = useNativeSegwitAccountIndexAddressIndexZero(currentAccount);
  const taprootAddress = useZeroIndexTaprootAddress(currentAccount);

  const address = type === 'btc-taproot' ? taprootAddress : nativeSegwitAddress;
  // HACK -- Cat21: the taproot address is where cats (and ordinals) are
  // received, so it's headed "Receive a CAT-21 cat" rather than the address
  // type. "Taproot" reads as jargon: an expert already knows the bc1p prefix,
  // and everyone else is just confused by it. The layout prepends "Receive".
  const title = type === 'btc-taproot' ? 'a CAT-21 cat' : 'BTC';

  return (
    <ReceiveTokensLayout
      address={address}
      warning={
        <ReceiveNotes>
          {type === 'btc' && paymentAddressReceiveNote}
          {catsOnlyReceiveNote}
        </ReceiveNotes>
      }
      onCopyAddressToClipboard={async () => {
        analytics.track('copy_btc_address_to_clipboard', { type });
        await copyToClipboard(address);
        toast.success('Copied to clipboard!');
      }}
      title={title}
    />
  );
}
