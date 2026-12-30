import type { Cat21CreateAskIntent, Cat21RpcAskSuccess } from '../types';

/**
 * Inputs the ask builder needs to assemble a `Cat21RpcAskSuccess`.
 * The cat UTXO comes from cat21-ord (proof of ownership); price and
 * payment address come from the validated intent.
 *
 * Why no PSBT here: cat21_create_ask does NOT commit anything on-chain.
 * The seller publishes a structured ask object; buyers later construct
 * a bid PSBT (SDK's `buildCat21BidPsbt`) that the seller signs
 * and broadcasts via `cat21_accept_bid`. The PSBT-construction shape is
 * deliberate (CLAUDE.md HARD RULE #6 + SDK's "buyer-initiated" model):
 * keeping asks as data and the only cat-spending PSBT as the
 * fully-signed acceptance tx means there is exactly one moment where a
 * cat-bearing input is signed, and it carries the cryptographic gate of
 * the seller's signature reviewing the buyer's bytes.
 */
export interface BuildAskArgs {
  intent: Cat21CreateAskIntent;
  sellerUtxo: { txid: string; vout: number };
}

/**
 * Builds the structured ask object returned by `cat21_create_ask`.
 *
 * No PSBT, no signature, no broadcast. The wallet has already proven
 * ownership via cat21-ord lookup before calling this builder; the
 * builder's only job is to assemble the `Cat21RpcAskSuccess.ask`
 * payload from the validated intent + resolved seller UTXO.
 */
export function buildAsk(args: BuildAskArgs): Cat21RpcAskSuccess['ask'] {
  return {
    catId: args.intent.catId,
    sellerUtxo: { txid: args.sellerUtxo.txid, vout: args.sellerUtxo.vout },
    priceSats: args.intent.priceSats,
    paymentAddress: args.intent.paymentAddress,
  };
}
