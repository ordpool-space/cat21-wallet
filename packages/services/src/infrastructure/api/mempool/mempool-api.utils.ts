import {
  WalletDefaultNetworkConfigurationIds,
  defaultNetworkConfigurationsSchema,
} from '@leather.io/models';

import {
  selectBitcoinApiUrl,
  selectNetworkConfigurationId,
} from '../../settings/settings.selectors';
import { UserSettings } from '../../settings/settings.service';

export function getMempoolUrlFromUserSettings(settings: UserSettings): string | null {
  const networkConfigurationId = selectNetworkConfigurationId(settings);
  const isCustomNetwork =
    !defaultNetworkConfigurationsSchema.safeParse(networkConfigurationId).success;
  /* HACK -- Cat21: the built-in regtest network, also under its second name
     devnet, reads its coins and history from its `bitcoinUrl`, the local
     regtest stack's rbitcoin. Upstream:
  return isCustomNetwork ||
    networkConfigurationId === WalletDefaultNetworkConfigurationIds.sbtcTestnet ||
    networkConfigurationId === WalletDefaultNetworkConfigurationIds.sbtcDevenv
    ? selectBitcoinApiUrl(settings)
    : null;
  */
  return isCustomNetwork ||
    networkConfigurationId === WalletDefaultNetworkConfigurationIds.regtest ||
    networkConfigurationId === WalletDefaultNetworkConfigurationIds.devnet
    ? selectBitcoinApiUrl(settings)
    : null;
}
