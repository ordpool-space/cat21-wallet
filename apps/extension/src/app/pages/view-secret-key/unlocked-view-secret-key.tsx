import { useEffect } from 'react';

// HACK -- Cat21: see their uses below.
import { hideStoredKeyIfLocked, mayShowStoredKey } from '@app/common/after-other-window';
import { usePhraseOnScreen } from '@app/common/phrase-on-screen';
import { Content } from '@app/components/layout';
import { Header } from '@app/components/layout/headers/header';
import { HeaderBackButton } from '@app/components/layout/headers/header-back-button';
import { HeaderGrid, HeaderGridRightCol } from '@app/components/layout/headers/header-grid';
import {
  DescriptionColumn,
  TwoColumnLayout,
} from '@app/components/layout/layouts/two-column.layout';
import { WalletName } from '@app/components/wallet-name';
import { useActiveWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';
import { SecretKey } from '@app/ui/components/secret-key/secret-key';

export function UnlockedViewSecretKey() {
  const activeWalletSecretKey = useActiveWalletSecretKey();
  // HACK -- Cat21: it may be written down now.
  usePhraseOnScreen('stored');
  /* HACK -- Cat21: words that are shown go with a lock this window missed, as soon as a person
     comes back to it. */
  useEffect(() => {
    function look() {
      if (document.visibilityState !== 'hidden') void hideStoredKeyIfLocked();
    }
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, []);

  return (
    <>
      <Header px="space.04">
        {/* HACK -- Cat21: this wallet's name beside the way back. */}
        <HeaderGrid
          leftCol={<HeaderBackButton />}
          rightCol={
            <HeaderGridRightCol>
              <WalletName />
            </HeaderGridRightCol>
          }
        />
      </Header>
      <Content>
        <TwoColumnLayout
          leftColumn={
            <DescriptionColumn
              title="Secret Key"
              /* HACK -- Cat21: a Secret Key has 12 or 24 words. Upstream:
              description="These 24 words are your Secret Key. They create your account, and you sign in on
            different devices with them. Make sure to save these somewhere safe. If you lose these
            words, you lose your account."
              */
              description="These words are your Secret Key. They create your account, and you sign in on
            different devices with them. Make sure to save these somewhere safe. If you lose these
            words, you lose your account."
            />
          }
          // HACK -- Cat21: mayGive. Upstream: <SecretKey secretKey={activeWalletSecretKey ?? ''} />
          rightColumn={
            <SecretKey secretKey={activeWalletSecretKey ?? ''} mayGive={mayShowStoredKey} />
          }
        />
      </Content>
    </>
  );
}
