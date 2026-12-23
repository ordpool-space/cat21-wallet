import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { Box, BoxProps, styled } from 'leather-styles/jsx';

import { WalletName } from '@app/components/wallet-name';

interface LogoBoxProps extends BoxProps {
  onClick?(): void;
}

export function LogoBox({ onClick, ...props }: LogoBoxProps) {
  return (
    <Box height="headerContainerHeight" margin="auto" px="space.02" hideBelow="sm" {...props}>
      {/* HACK -- Cat21: the symbol and the name of this wallet. Upstream:
      <Logo data-testid={OnboardingSelectors.LogoRouteToHome} onClick={onClick} /> */}
      <styled.button
        type="button"
        data-testid={OnboardingSelectors.LogoRouteToHome}
        onClick={onClick}
        cursor="pointer"
        height="headerContainerHeight"
      >
        <WalletName />
      </styled.button>
    </Box>
  );
}
