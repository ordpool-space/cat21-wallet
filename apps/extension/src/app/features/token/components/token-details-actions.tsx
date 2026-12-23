import { useLocation, useNavigate } from 'react-router';

import { Flex, styled } from 'leather-styles/jsx';

import { RouteUrls } from '@shared/route-urls';

interface TokenDetailsPillButtonProps {
  label: string;
  onClick(): void;
  disabled?: boolean;
  testId?: string;
}

function TokenDetailsPillButton({ label, onClick, disabled, testId }: TokenDetailsPillButtonProps) {
  return (
    <styled.button
      type="button"
      display="inline-flex"
      alignItems="center"
      justifyContent="center"
      px="space.03"
      py="space.02"
      height="36px"
      flex="1"
      bg="ink.background-primary"
      border="default"
      borderRadius="999px"
      textStyle="label.02"
      color={disabled ? 'ink.text-subdued' : 'ink.text-primary'}
      opacity={disabled ? 0.6 : 1}
      _hover={disabled ? undefined : { bg: 'ink.component-background-hover', cursor: 'pointer' }}
      onClick={disabled ? undefined : onClick}
      data-testid={testId}
    >
      {label}
    </styled.button>
  );
}

interface TokenDetailsActionsRowProps {
  receivePath: string;
}

export function TokenDetailsActionsRow({ receivePath }: TokenDetailsActionsRowProps) {
  const navigate = useNavigate();
  const location = useLocation();

  return (
    <Flex
      gap="space.02"
      alignItems="center"
      justifyContent="center"
      flexWrap="nowrap"
      px="space.05"
      py="space.01"
      width="100%"
      maxWidth="390px"
      margin="0 auto"
    >
      <TokenDetailsPillButton
        label="Send"
        onClick={() =>
          void navigate(RouteUrls.SendCryptoAsset, { state: { backgroundLocation: location } })
        }
        testId="token-details-send-btn"
      />
      <TokenDetailsPillButton
        label="Receive"
        onClick={() => void navigate(receivePath, { state: { backgroundLocation: location } })}
        testId="token-details-receive-btn"
      />
    </Flex>
  );
}
