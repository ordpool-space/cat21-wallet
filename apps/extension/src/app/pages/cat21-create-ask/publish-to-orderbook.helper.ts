/**
 * Pure logic behind the ask publish (`askPublisher`, used by
 * `usePublishToOrderbook` and `cat21_create_ask` over MCP), kept apart so the
 * shape-sensitive parts are unit-testable without a React/Redux/inversify
 * harness.
 *
 * The load-bearing piece is `resolveAskBundle`: it turns cat21-ord's
 * `/output/<outpoint>.cats` into the cat NUMBERS the orderbook DTO expects.
 * cat21-ord emits those as inscription-id STRINGS (e.g. "<txid>i0"), never
 * numbers; treating them as numbers is the exact production bug the
 * cat21-indexer `getCatsAtOutput` regression documents. This helper only ever
 * compares them as strings and resolves each id to a number via `/cat/<id>`
 * (under `--index-cat21` the inscription number IS the cat number).
 */
import {
  Cat21AskPublishError,
  type Cat21OrderbookError,
} from '@app/common/cat21-orderbook/cat21-orderbook.types';

/** The request options the cat21-ord client accepts (mirrors its ApiRequestOptions). */
interface OrdReadOptions {
  signal?: AbortSignal;
  skipCache?: boolean;
}

/** The two cat21-ord reads the bundle resolution needs, typed structurally. */
interface BundleCatNumberResolver {
  fetchCat21(id: string, options?: OrdReadOptions): Promise<{ number: number }>;
  fetchOutput(outpoint: string, options?: OrdReadOptions): Promise<{ cats: string[] }>;
}

type AskNetwork = 'mainnet' | 'testnet3' | 'testnet4' | 'signet' | 'regtest';

/**
 * Map the wallet's active bitcoin network mode to the ask's network tag,
 * which the backend validates against its deployment. Production is 'mainnet'
 * (ADR-7); the E2E chain-truth suite drives 'regtest' against a real regtest
 * orderbook backend. Any other mode collapses to 'testnet3'.
 */
export function toAskNetwork(mode: string): AskNetwork {
  if (mode === 'mainnet') return 'mainnet';
  if (mode === 'regtest') return 'regtest';
  return 'testnet3';
}

interface ResolvedAskBundle {
  headlineNumber: number;
  /** Every cat number on the UTXO, in the order ord returned the ids. */
  bundleCatNumbers: number[];
}

/**
 * Resolve the headline cat number and the full bundle-of-numbers riding on the
 * seller's UTXO.
 *
 * `fetchOutput` is called with `skipCache: true` on purpose: the bundle must be
 * the LIVE set at publish time, because the backend cross-checks it against
 * ord's live `/output` and rejects on `cats-bundle-drift`. The headline id is
 * resolved once and reused when it appears in the bundle, saving a redundant
 * `/cat/<id>` round-trip for the common single-cat UTXO.
 */
export async function resolveAskBundle(
  ord: BundleCatNumberResolver,
  args: { catId: string; sellerUtxo: { txid: string; vout: number } }
): Promise<ResolvedAskBundle> {
  const headline = await ord.fetchCat21(args.catId);
  const outpoint = `${args.sellerUtxo.txid}:${args.sellerUtxo.vout}`;
  const output = await ord.fetchOutput(outpoint, { skipCache: true });
  const bundleCatNumbers = await Promise.all(
    output.cats.map(async id =>
      id === args.catId ? headline.number : (await ord.fetchCat21(id)).number
    )
  );
  return { headlineNumber: headline.number, bundleCatNumbers };
}

/**
 * The error the sell form shows for a failed publish: the orderbook's own error
 * when it refused the ask, otherwise a network error carrying the message.
 */
export function publishFailureOf(err: unknown): Cat21OrderbookError {
  if (err instanceof Cat21AskPublishError) return err.orderbookError;
  return { code: 'network-error', detail: err instanceof Error ? err.message : String(err) };
}
