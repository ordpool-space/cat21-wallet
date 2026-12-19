import { useNavigate } from 'react-router';

import { Flex } from 'leather-styles/jsx';

import { RouteUrls } from '@shared/route-urls';

import { ActionButton } from './action-button';
import { FundButtons } from './fund-buttons';
import { TransferButtons } from './transfer-buttons';

export function AccountActions() {
  const navigate = useNavigate();

  return (
    <Flex gap={['space.01', 'space.04']} overflowX="scroll">
      <FundButtons />
      <TransferButtons />

      {/* HACK -- Cat21: Mint entry on the home action row. Lands on
          RouteUrls.Cat21Mint, a recipient + feeRate form that submits
          to Cat21MintConfirm (the existing SDK-gated confirm route).
          */}
      <ActionButton
        data-testid="cat21-mint-home-button"
        onClick={() => void navigate(RouteUrls.Cat21Mint)}
        variant="outline"
      >
        Mint cat
      </ActionButton>

      {/* HACK -- Cat21: My-cats list entry on the home action row
          (iter 13f). Lists cats at the active account from cat21-ord;
          per-row Transfer / List-for-sale buttons deep-link the
          iter-13d/e form pages with the catId prefilled. */}
      <ActionButton
        data-testid="cat21-list-home-button"
        onClick={() => void navigate(RouteUrls.Cat21List)}
        variant="outline"
      >
        My cats
      </ActionButton>
    </Flex>
  );
}
