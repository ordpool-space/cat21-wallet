import { describe, expect, it } from 'vitest';

import walletConfigJson from '../../../../../config/wallet-config.json';
import { cat21WalletConfig } from './cat21-wallet-config';

describe('cat21WalletConfig', () => {
  it('keeps Bitcoin and BTC send on', () => {
    expect(cat21WalletConfig.bitcoinEnabled).toBe(true);
    expect(cat21WalletConfig.bitcoinSendEnabled).toBe(true);
  });

  it('carries no in-app message and no promo card', () => {
    expect(cat21WalletConfig.messages).toEqual({ global: [] });
    expect(cat21WalletConfig.promoCardEnabled).toBe(false);
  });

  it('switches sBTC, its sponsorships and swaps off and names no sBTC endpoint', () => {
    expect(cat21WalletConfig.swapsEnabled).toBe(false);
    expect(cat21WalletConfig.sbtc).toEqual({
      enabled: false,
      contracts: { mainnet: { address: '' }, testnet: { address: '' } },
      emilyApiUrl: '',
      sponsorshipApiUrl: { mainnet: '', testnet: '' },
      swapsEnabled: false,
      sponsorshipsEnabled: false,
    });
  });

  it('keeps the spam filter whitelist of Leather’s config file', () => {
    expect(cat21WalletConfig.spamFilterWhitelist).toEqual(walletConfigJson.spamFilterWhitelist);
    expect(cat21WalletConfig.spamFilterWhitelist).toContain('DOG.GO.TO.THE.MOON');
  });
});
