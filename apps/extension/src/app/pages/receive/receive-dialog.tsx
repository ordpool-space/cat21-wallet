import { useNavigate } from 'react-router';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { css } from 'leather-styles/css';
import { Box, Stack } from 'leather-styles/jsx';

import { Sheet, SheetHeader, Tabs } from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';

import { useLocationState } from '@app/common/hooks/use-location-state';
import { useBackgroundLocationRedirect } from '@app/routes/hooks/use-background-location-redirect';
import { useHasCurrentBitcoinAccount } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';

import { ReceiveTokens } from './components/receive-tokens';

type ReceiveSheet = 'full' | 'collectible';

export const receiveTabStyle = {
  mt: 'space.03',
  paddingX: 'space.05',
  pb: 'space.05',
  minHeight: '260px',
};

interface ReceiveSheetProps {
  type?: 'full' | 'collectible';
}

export function ReceiveSheet({ type = 'full' }: ReceiveSheetProps) {
  useBackgroundLocationRedirect();

  const backgroundLocation = useLocationState<Location>('backgroundLocation');
  const navigate = useNavigate();
  const hasBitcoinKeys = useHasCurrentBitcoinAccount();

  const title =
    type === 'full' ? (
      <>
        Choose asset <br /> to receive
      </>
    ) : (
      <>
        Receive <br /> collectible
      </>
    );

  // HACK -- Cat21: the part of the collectibles lists no address, a cat goes to the Taproot
  // address under "Tokens". A Ledger without bitcoin keys has no address to list at all.
  const noAddress = <Stack className={css(receiveTabStyle)} />;

  return (
    <Sheet
      header={
        <SheetHeader
          variant="large"
          title={title}
          onClose={() => navigate(backgroundLocation ?? '..')}
        />
      }
      onClose={() => navigate(backgroundLocation ?? '..')}
      isShowing
    >
      {type === 'collectible' && noAddress}
      {type === 'full' && (
        <Tabs.Root defaultValue="tokens">
          <Tabs.List>
            <Tabs.Trigger value="tokens" data-testid={HomePageSelectors.ReceiveAssetsTab}>
              Tokens
            </Tabs.Trigger>
            <Tabs.Trigger
              value="collectibles"
              data-testid={HomePageSelectors.ReceiveCollectiblesTab}
            >
              Collectibles
            </Tabs.Trigger>
          </Tabs.List>
          <Tabs.Content value="tokens">
            {/* FIXME 96px should be sizes.footerHeight */}
            <Box mb={{ base: '96px', md: 'unset' }}>
              {hasBitcoinKeys ? (
                <ReceiveTokens
                  onClickQrBtc={() =>
                    navigate(`${RouteUrls.Home}${RouteUrls.ReceiveBtc}`, {
                      state: { backgroundLocation },
                    })
                  }
                  onClickQrBtcTaproot={() =>
                    navigate(`${RouteUrls.Home}${RouteUrls.ReceiveBtcTaproot}`, {
                      state: { backgroundLocation },
                    })
                  }
                />
              ) : (
                noAddress
              )}
            </Box>
          </Tabs.Content>
          <Tabs.Content value="collectibles">{noAddress}</Tabs.Content>
        </Tabs.Root>
      )}
    </Sheet>
  );
}
