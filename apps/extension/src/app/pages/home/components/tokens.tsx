import { Outlet, useLocation, useNavigate } from 'react-router';

import { HomePageSelectors } from '@tests/selectors/home.selectors';
import { Stack } from 'leather-styles/jsx';

import { createTokenDetailsPath } from '@leather.io/features';
import type { SerializedCryptoAssetId } from '@leather.io/utils';

import { TokenList } from '@app/features/asset-list/token-list';
import { useFlags } from '@app/features/feature-flags';
import { TrendingTokens } from '@app/features/trending-tokens/trending-tokens';

import { AeusdcRetirementCallout } from './aeusdc-retirement-callout';
import { TokensTabHeader } from './tokens-tab-header';

export function Tokens() {
  const navigate = useNavigate();
  const location = useLocation();
  const { releaseTrendingTokens } = useFlags();

  function handleSelectAsset(assetId: SerializedCryptoAssetId) {
    void navigate(createTokenDetailsPath(assetId), { state: { backgroundLocation: location } });
  }

  return (
    <Stack data-testid={HomePageSelectors.AssetList} gap="space.05" pb="space.03">
      <AeusdcRetirementCallout />
      {/* HACK -- Cat21: an account without activity shows its balance like any other. */}
      <TokensTabHeader />
      <TokenList filter="enabled" onSelectAsset={handleSelectAsset} showDepositButtons />
      {releaseTrendingTokens && <TrendingTokens onSelectAsset={handleSelectAsset} />}
      {/* HACK -- Cat21: the token list carries no learn section. */}
      <Outlet />
    </Stack>
  );
}
