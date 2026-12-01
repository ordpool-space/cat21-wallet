import { toPaymentAddress, validateCat21BuyOfferPsbt } from 'ordpool-sdk/core';

import { type Cat21RpcDeps, walletNetworkToSdkNetwork } from '../cat21-rpc.service';

/**
 * `Cat21RpcDeps.validateBuyOfferPsbt` as the popup wires it: the SDK's
 * `validateCat21BuyOfferPsbt`, with the wallet's network string translated to
 * the SDK's Network enum and the seller payment address branded at this
 * ingress. Branding is legitimate here per the SDK's `toPaymentAddress`
 * contract: the value is the wallet's OWN payment address from the account
 * context (cat21-rpc.service.ts passes accountCtx.paymentAddress), not an
 * on-chain owner lookup. The seam specs call this same function.
 */
export function validateBuyOfferPsbtWithSdk(
  args: Parameters<Cat21RpcDeps['validateBuyOfferPsbt']>[0]
): ReturnType<Cat21RpcDeps['validateBuyOfferPsbt']> {
  return validateCat21BuyOfferPsbt({
    psbt: args.psbt,
    expectedSellerUtxo: args.expectedSellerUtxo,
    floorPriceSats: args.floorPriceSats,
    expectedSellerPaymentAddress: toPaymentAddress(args.expectedSellerPaymentAddress),
    network: walletNetworkToSdkNetwork(args.network),
  });
}
