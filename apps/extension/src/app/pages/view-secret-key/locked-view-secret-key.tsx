import { useEffect } from 'react';
import { Outlet } from 'react-router';

import { Flex } from 'leather-styles/jsx';

import { analytics } from '@shared/utils/analytics';

import { Content } from '@app/components/layout';
import { Header } from '@app/components/layout/headers/header';
import { HeaderBackButton } from '@app/components/layout/headers/header-back-button';
import { HeaderGrid, HeaderGridRightCol } from '@app/components/layout/headers/header-grid';
import { RequestPassword } from '@app/components/request-password';
import { WalletName } from '@app/components/wallet-name';

interface LockedViewSecretKeyProps {
  onUnlock(): void;
}
export function LockedViewSecretKey({ onUnlock }: LockedViewSecretKeyProps) {
  useEffect(() => {
    analytics.page('view', '/save-secret-key');
  }, []);

  return (
    <Flex height="100vh" direction="column">
      <Header px="space.04">
        {/* HACK -- Cat21: this wallet's name, which the card shows from `sm` on. */}
        <HeaderGrid
          leftCol={<HeaderBackButton />}
          rightCol={
            <HeaderGridRightCol>
              <WalletName hideFrom="sm" />
            </HeaderGridRightCol>
          }
        />
      </Header>
      <Content>
        <RequestPassword onSuccess={onUnlock} />
        <Outlet />
      </Content>
    </Flex>
  );
}
