import { useNavigate } from 'react-router';

import { TokenDetailsSelectors } from '@tests/selectors/token-details.selectors';
import { Flex, Stack } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import {
  BalanceNotKnownLine,
  failedReadReason,
} from '@app/components/balance/balance-not-known-line';
import { Content } from '@app/components/layout';
import { forgetAddressScanFrontiers } from '@app/query/bitcoin/address-scan';
import { useRetryBtcReads } from '@app/query/common/account-balance/use-retry-btc-reads';

import { TokenDetailsHeader } from './components/token-details-header';

interface BitcoinBalanceNotReadProps {
  errorMessage: string;
}

/** The page of bitcoin while its coins could not be read: why, and a way to read them again. */
export function BitcoinBalanceNotRead({ errorMessage }: BitcoinBalanceNotReadProps) {
  const navigate = useNavigate();
  const { isRetrying, retry } = useRetryBtcReads();

  function readAgain() {
    forgetAddressScanFrontiers();
    retry();
  }

  return (
    <Content>
      <Stack width="100%" gap="space.00" data-testid={TokenDetailsSelectors.TokenDetailsError}>
        <TokenDetailsHeader title="Bitcoin" />
        <Flex
          direction="column"
          width="100%"
          maxWidth={['100%', null, '780px']}
          margin="0 auto"
          px="space.05"
          py="space.05"
          gap="space.06"
          bg="ink.background-primary"
          borderRadius={['0', null, 'md']}
        >
          <BalanceNotKnownLine
            label="Balance unknown"
            reason={failedReadReason(errorMessage)}
            isRetrying={isRetrying}
            onRetry={readAgain}
            labelTextStyle="heading.05"
            testIdPrefix="token-details-balance"
          />
          <Button fullWidth onClick={() => navigate(-1)}>
            Go back
          </Button>
        </Flex>
      </Stack>
    </Content>
  );
}
