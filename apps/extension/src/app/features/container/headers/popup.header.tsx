import { Box } from 'leather-styles/jsx';

import { Flag, Logo } from '@leather.io/ui';

import { useSwitchAccountSheet } from '@app/common/switch-account/use-switch-account-sheet-context';
import { Header } from '@app/components/layout/headers/header';
import { HeaderGrid, HeaderGridRightCol } from '@app/components/layout/headers/header-grid';
import { CurrentAccountAvatar } from '@app/features/current-account/current-account-avatar';
import { CurrentAccountName } from '@app/features/current-account/current-account-name';
import { TotalBalance } from '@app/features/total-balance/total-balance';

interface PopupHeaderProps {
  showSwitchAccount?: boolean;
  balance?: 'all' | 'stx';
  /* HACK -- Cat21: names the account, and does not switch it. */
  isSwitchAccountOff?: boolean;
}

export function PopupHeader({
  showSwitchAccount,
  balance,
  isSwitchAccountOff = false,
}: PopupHeaderProps) {
  const { isShowingSwitchAccount, setIsShowingSwitchAccount } = useSwitchAccountSheet();

  return (
    <Header>
      <HeaderGrid
        gridTemplateColumns="auto auto"
        leftCol={
          <>
            {showSwitchAccount ? (
              <Flag
                align="middle"
                img={<CurrentAccountAvatar />}
                // HACK -- Cat21: upstream:
                // onClick={() => setIsShowingSwitchAccount(!isShowingSwitchAccount)}
                // cursor="pointer"
                onClick={
                  isSwitchAccountOff
                    ? undefined
                    : () => setIsShowingSwitchAccount(!isShowingSwitchAccount)
                }
                cursor={isSwitchAccountOff ? 'default' : 'pointer'}
                width="100%"
              >
                {/* HACK -- Cat21: upstream: <CurrentAccountName /> */}
                <CurrentAccountName isSwitchAccountOff={isSwitchAccountOff} />
              </Flag>
            ) : (
              <Box height="headerPopupHeight" margin="auto" px="space.02">
                <Logo />
              </Box>
            )}
          </>
        }
        rightCol={
          <HeaderGridRightCol>
            {balance && <TotalBalance displayAddresssBalanceOf={balance} />}
          </HeaderGridRightCol>
        }
      />
    </Header>
  );
}
