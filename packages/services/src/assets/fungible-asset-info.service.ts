import { injectable } from 'inversify';

import { CryptoAssetProtocols, FungibleCryptoAsset } from '@leather.io/models';
import { assertUnreachable } from '@leather.io/utils';

import {
  LeatherApiClient,
  LeatherApiLocale,
} from '../infrastructure/api/leather/leather-api.client';
import { AssetDescription } from '../types/asset.types';

/* HACK -- Cat21: the bundled BTC description. Sources: the white paper
   "Bitcoin: A Peer-to-Peer Electronic Cash System" (posted to the
   cryptography mailing list on 31 October 2008); the genesis block's
   timestamp, 2009-01-03 18:15:05 UTC; and Bitcoin Core's block subsidy,
   `50 * COIN` halved every `nSubsidyHalvingInterval = 210000` blocks
   (`GetBlockSubsidy` in src/validation.cpp, src/kernel/chainparams.cpp),
   which sums to just under 50 x 210 000 x 2 = 21 000 000 BTC. */
const btcDescription =
  'Bitcoin is a peer-to-peer electronic cash system. Satoshi Nakamoto described it in a white paper published on 31 October 2008; its genesis block is dated 3 January 2009. New bitcoin enters circulation through the block subsidy, which started at 50 BTC and halves every 210,000 blocks, so the total supply approaches 21 million BTC and never exceeds it.';

@injectable()
export class FungibleAssetInfoService {
  constructor(private readonly leatherApiClient: LeatherApiClient) {}

  public async getAssetDescription(
    asset: FungibleCryptoAsset,
    locale: LeatherApiLocale,
    signal?: AbortSignal
  ): Promise<AssetDescription> {
    /* HACK -- Cat21: the BTC description ships with the wallet, so showing it
       sends no request. Upstream:
    switch (asset.protocol) {
      case CryptoAssetProtocols.nativeBtc:
      case CryptoAssetProtocols.nativeStx:
        return await this.leatherApiClient.fetchNativeTokenDescription(asset.symbol, locale, {
          signal,
        });
    */
    switch (asset.protocol) {
      case CryptoAssetProtocols.nativeBtc:
        return { description: btcDescription };
      case CryptoAssetProtocols.nativeStx:
        return await this.leatherApiClient.fetchNativeTokenDescription(asset.symbol, locale, {
          signal,
        });
      case CryptoAssetProtocols.sip10:
        return await this.leatherApiClient.fetchSip10TokenDescription(asset.contractId, locale, {
          signal,
        });
      default:
        return assertUnreachable(asset);
    }
  }
}
