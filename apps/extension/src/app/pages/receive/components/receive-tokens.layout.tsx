import QRCode from 'react-qr-code';
import { useNavigate } from 'react-router';

import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { Box, Flex, styled } from 'leather-styles/jsx';
import { token } from 'leather-styles/tokens';

import { AddressDisplayer, Button, Sheet, SheetHeader } from '@leather.io/ui';

import { useLocationState } from '@app/common/hooks/use-location-state';
import { useBackgroundLocationRedirect } from '@app/routes/hooks/use-background-location-redirect';

interface ReceiveTokensLayoutProps {
  address: string;
  accountName?: string;
  onCopyAddressToClipboard(address: string): void;
  title: string;
  warning?: React.JSX.Element;
}

interface ReceiveHeaderProps {
  title: string;
  onClose(): void;
}
/**
 * HACK -- Cat21: the title takes one line, and what follows starts 16 px higher, in the empty
 * part of the header below the title. The X stays where the header puts it. The part that
 * scrolls ends 16 px higher as well, and the bottom padding in ReceiveTokensLayout counts on
 * that: change both together.
 */
function ReceiveHeader({ title, onClose }: ReceiveHeaderProps) {
  return (
    <Box mb="-16px">
      <SheetHeader title={`Receive ${title}`} onClose={onClose} />
    </Box>
  );
}

export function ReceiveTokensLayout(props: ReceiveTokensLayoutProps) {
  useBackgroundLocationRedirect();

  const { address, accountName, onCopyAddressToClipboard, title, warning } = props;
  const navigate = useNavigate();
  const backgroundLocation = useLocationState<Location>('backgroundLocation');

  return (
    <Sheet
      header={
        /* HACK -- Cat21: see ReceiveHeader. Upstream:
        <SheetHeader
          variant="large"
          title={
            <>
              Receive <br /> {title}
            </>
          }
          onClose={() => navigate(backgroundLocation ?? '..')}
        /> */
        <ReceiveHeader title={title} onClose={() => navigate(backgroundLocation ?? '..')} />
      }
      isShowing
      onClose={() => navigate(backgroundLocation ?? '..')}
      footer={
        <Button fullWidth onClick={() => onCopyAddressToClipboard(address)}>
          Copy address
        </Button>
      }
    >
      {warning && warning}
      <Flex
        alignItems="center"
        flexDirection="column"
        /* HACK -- Cat21: with the 16 px of ReceiveHeader these 40 px are the 56 px of the fade
           above the button, so the address can scroll out of it, and a window of 600 px does not
           scroll. Change both together. Upstream:
        pb={['space.05', 'space.08']}
        style={{ marginBottom: token('sizes.footerHeight') }} */
        pb={['space.07', 'space.09']}
        px="space.05"
      >
        {/* HACK -- Cat21: the white around the code is at least four of its modules, 18.2 px for
            the address with the largest ones. Upstream: <Box mt="space.06" mx="auto"> */}
        <Box mt="20px" mx="auto">
          <Flex alignItems="center" justifyContent="center" mx="auto" position="relative">
            <QRCode
              bgColor={token('colors.ink.background-primary')}
              fgColor={token('colors.ink.text-primary')}
              size={132}
              style={{ height: 'auto', maxWidth: '100%', width: '100%' }}
              value={address}
              viewBox="0 0 132 132"
            />
          </Flex>
        </Box>
        <Flex alignItems="center" flexDirection="column">
          {accountName && (
            <styled.span mt="space.05" textStyle="label.01">
              {accountName}
            </styled.span>
          )}
          <AddressDisplayer
            data-testid={SharedComponentsSelectors.AddressDisplayer}
            address={address}
            justifyContent="center"
            maxWidth="300px"
            /* HACK -- Cat21: the line of the address adds the rest of the white. Upstream:
            mt="space.04" */
            mt="14px"
          />
        </Flex>
      </Flex>
    </Sheet>
  );
}
