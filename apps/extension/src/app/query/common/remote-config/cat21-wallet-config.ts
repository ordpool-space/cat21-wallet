import type { RemoteConfig } from '@leather.io/query';

/** Keys the wallet reads from the config that `RemoteConfig` does not declare. */
interface Cat21WalletConfigExtras {
  promoCardEnabled: boolean;
  swapsEnabled: boolean;
  spamFilterWhitelist: string[];
  /** The full sBTC block `useConfigSbtc` reads (remote-config.query.ts). */
  sbtc: {
    enabled: boolean;
    contracts: Record<'mainnet' | 'testnet', { address: string }>;
    emilyApiUrl: string;
    sponsorshipApiUrl: { mainnet: string; testnet: string };
    swapsEnabled: boolean;
    sponsorshipsEnabled: boolean;
  };
}

/**
 * The wallet configuration of the CAT-21 wallet, bundled. Leather's wallet
 * reads it from a file in Leather's GitHub repository at runtime, which lets
 * whoever controls that file put text into the wallet (`messages`, shown as
 * in-app banners) and switch features such as BTC send off. This wallet
 * fetches nothing: these are the values it uses.
 *
 * - BTC send and Bitcoin on.
 * - No in-app messages, no promo cards.
 * - Stacks is off (`stacksSwitchedOff`), so sBTC, its sponsorships and swaps
 *   are off, and no sBTC contract or Emily API is named.
 * - The spam filter's whitelist is the one Leather's config carries
 *   (`config/wallet-config.json`), token names the filter would otherwise hide.
 */
export const cat21WalletConfig: RemoteConfig & Cat21WalletConfigExtras = {
  messages: { global: [] },
  bitcoinEnabled: true,
  bitcoinSendEnabled: true,
  nftMetadataEnabled: true,
  tokensEnabledByDefault: [],
  promoCardEnabled: false,
  swapsEnabled: false,
  spamFilterWhitelist: [
    'DOG.GO.TO.THE.MOON',
    'DOG.GO.TO.THE.MOON Transfer',
    'SUSDH.SUSDH.SUSDH.SUSDH',
    'SUSDH.SUSDH.SUSDH.SUSDH Transfer',
    'USDH.USDH.USDH.USDH',
    'USDH.USDH.USDH.USDH Transfer',
  ],
  sbtc: {
    enabled: false,
    contracts: { mainnet: { address: '' }, testnet: { address: '' } },
    emilyApiUrl: '',
    sponsorshipApiUrl: { mainnet: '', testnet: '' },
    swapsEnabled: false,
    sponsorshipsEnabled: false,
  },
};
