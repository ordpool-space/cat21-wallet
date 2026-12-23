import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { Box, Flex, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { WalletName, WalletSymbol } from '@app/components/wallet-name';

/* HACK -- Cat21: what this wallet says about itself. */
const welcomeTitle = 'A wallet for bitcoin and CAT-21 cats';
const welcomeText =
  'Send and receive bitcoin. Mint, send, sell and bid on cats. Your AI agents can use it too, within the limits you set. This is a hot wallet: your Secret Key is stored in this browser, encrypted with your password.';

interface WelcomeLayoutProps {
  isGeneratingWallet: boolean;
  onSelectConnectLedger(): void;
  onStartOnboarding(): void;
  onRestoreWallet(): void;
}
export function WelcomeLayout({
  isGeneratingWallet,
  onStartOnboarding,
  onSelectConnectLedger,
  onRestoreWallet,
}: WelcomeLayoutProps): React.JSX.Element {
  return (
    <Flex flexDir={['column-reverse', null, 'row']} minW="100vw" minH="100vh">
      <Flex flexDir="column" bg="ink.background-primary" flex={[1, null, 2]} p="space.05">
        <Flex
          flexDir="column"
          flex={[1, null, 0]}
          justifyContent={['end', null, 'flex-start']}
          color="ink.text-primary"
        >
          <styled.h1 hideBelow="md" textStyle="display.01" fontSize="9vw" lineHeight="7vw">
            {welcomeTitle}
          </styled.h1>
          <styled.h1 hideFrom="md" textStyle="heading.03" maxWidth="996px">
            {welcomeTitle}
          </styled.h1>

          <styled.p
            textStyle={['label.01', 'heading.04']}
            mt={['space.02', 'space.07']}
            maxW="556px"
          >
            {welcomeText}
          </styled.p>
        </Flex>
        <Flex flexDir={['column', null, 'row']} gap="space.04" mt="space.07" width="100%">
          <Button
            onClick={onStartOnboarding}
            data-testid={OnboardingSelectors.SignUpBtn}
            aria-busy={isGeneratingWallet}
          >
            Create new wallet
          </Button>

          <Flex gap="space.04">
            <Button
              variant="outline"
              fullWidth
              flex={1}
              onClick={onRestoreWallet}
              data-testid={OnboardingSelectors.SignInLink}
            >
              Use existing key
            </Button>
            {/* HACK -- Cat21: Ledger entry hidden per ADR-7. CAT-21 wallet is a hot
                wallet by design; hardware-wallet flows are incompatible with the
                agent-mode auto-confirm path. Prop kept on the layout so callers
                (welcome.tsx) compile unchanged. Before it comes back: a coin picker
                in cat21-confirmation, because an account without an ordinals
                address funds fail-closed as one-address (resolveWalletFundingTopology)
                and the HQ funding rule (HQ CLAUDE.md, "Never let a user spend an
                asset to the miners by accident") requires the picker there; tracked
                in HQ TODOS.md.
                Original:
                <Button variant="outline" fullWidth flex={1} onClick={onSelectConnectLedger}>
                  Use Ledger
                </Button> */}
            {void onSelectConnectLedger}
          </Flex>
        </Flex>
      </Flex>
      <Flex
        p="space.05"
        bg={['ink.background-primary', null, 'ink.text-primary']}
        color={['ink.text-primary', null, 'ink.background-primary']}
        flexDir="column"
        justifyContent="space-between"
        flex={[0, 1]}
      >
        {/* HACK -- Cat21: the name and the symbol of this wallet, and no link away. */}
        <WalletName color="inherit" />
        <Box hideBelow="md">
          <WalletSymbol size="100%" />
        </Box>
      </Flex>
    </Flex>
  );
}
