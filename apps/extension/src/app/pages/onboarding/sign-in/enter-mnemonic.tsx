import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';

import { Link } from '@leather.io/ui';
import { createNullArrayOfLength } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

// HACK -- Cat21: see its use below.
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
// HACK -- Cat21: see `otherWallet`.
import { ConfirmOtherWallet } from '@app/pages/onboarding/sign-in/confirm-other-wallet';
import { useSignIn } from '@app/pages/onboarding/sign-in/hooks/use-sign-in';
import { MnemonicForm } from '@app/pages/onboarding/sign-in/mnemonic-form';

interface EnterMnemonicProps {
  title: string;
  description: string;
  /** HACK -- Cat21: whether the wallet may take the place of a stored one. */
  canReplace: boolean;
}

export function EnterMnemonic({ title, description, canReplace }: EnterMnemonicProps) {
  const [twentyFourWordMode, setTwentyFourWordMode] = useState(true);
  const [mnemonic, setMnemonic] = useState<(string | null)[]>([]);
  // HACK -- Cat21: see `otherWallet`.
  const signIn = useSignIn(canReplace);
  const { otherWallet } = signIn;
  // HACK -- Cat21: the words typed so far.
  usePhraseOnScreen('unsaved', mnemonic.some(Boolean));
  const navigate = useNavigate();

  useEffect(() => {
    const emptyMnemonicArray = twentyFourWordMode
      ? createNullArrayOfLength(24)
      : createNullArrayOfLength(12);
    setMnemonic(emptyMnemonicArray);
  }, [twentyFourWordMode]);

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
            <>
              <DescriptionColumn title={title} description={description} />
              <Link
                onClick={() => setTwentyFourWordMode(!twentyFourWordMode)}
                textStyle="label.03"
                width="fit-content"
                variant="text"
              >
                {twentyFourWordMode ? 'Have a 12-word Secret Key?' : 'Use 24 word Secret Key'}
              </Link>
            </>
          }
          rightColumn={
            // HACK -- Cat21: asked before a stored wallet goes, see use-sign-in.ts.
            otherWallet !== null ? (
              <ConfirmOtherWallet
                is={otherWallet.is}
                onGoOn={otherWallet.goOn}
                onKeep={() => void navigate(RouteUrls.Home)}
              />
            ) : (
              <MnemonicForm
                mnemonic={mnemonic}
                setMnemonic={setMnemonic}
                twentyFourWordMode={twentyFourWordMode}
                signIn={signIn}
              />
            )
          }
        />
      </Content>
    </>
  );
}
