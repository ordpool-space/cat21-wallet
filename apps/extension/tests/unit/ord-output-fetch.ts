import { type ClassifyOutpointOptions, Network } from 'ordpool-sdk/core';

/**
 * A `fetch` that answers `GET <index>/output/<outpoint>` the way the full ord
 * (`ord.ordpool.space`, on regtest `localhost:8081`) and cat21-ord
 * (`ord.cat21.space`, on regtest `localhost:8080`) answer it, for the outpoints
 * given, and 404 for everything else. A spec stubs `fetch` with it
 * to run the real content scan (`classifyOutpointAt`) at its IO boundary.
 */

/** ord's `/output/<outpoint>` fields the content scan reads (`api::Output`). */
export interface OrdOutputAnswer {
  /** The output's address; the scan refuses one that is not on its network. */
  address?: string;
  indexed: boolean;
  /** `null` from an ord without an inscription index. */
  inscriptions: string[] | null;
  /** `null` from an ord without a rune index; `{}` for "no runes". */
  runes: Record<string, unknown> | null;
  sat_ranges: [number, number][];
}

/** cat21-ord's `/output/<outpoint>` fields: `cats` is its renamed inscription list. */
export interface Cat21OrdOutputAnswer {
  address?: string;
  indexed: boolean;
  cats: string[];
  /** cat21-ord indexes no runes. */
  runes: null;
  sat_ranges: [number, number][];
}

export interface OutputAnswers {
  ord: OrdOutputAnswer;
  cat21Ord: Cat21OrdOutputAnswer;
}

const ordBase = 'https://ord.ordpool.space';
const cat21OrdBase = 'https://ord.cat21.space';
const regtestOrdBase = 'http://localhost:8081';
const regtestCat21OrdBase = 'http://localhost:8080';

/** The production indexes with the mainnet content scan, as the wallet reads them on mainnet. */
export const mainnetIndexes = {
  ordApiUrl: ordBase,
  cat21OrdApiUrl: cat21OrdBase,
  contentScan: { network: Network.Mainnet },
} satisfies ClassifyOutpointOptions;

/** The regtest indexes with the rare palindrome check on, as a build that sets it 'on' reads them. */
export const regtestPalindromesOnIndexes = {
  ordApiUrl: regtestOrdBase,
  cat21OrdApiUrl: regtestCat21OrdBase,
  contentScan: { network: Network.Regtest, rarePalindromes: 'on' },
} satisfies ClassifyOutpointOptions;

export function ordOutputFetch(answers: Record<string, OutputAnswers>) {
  return (input: string | URL | Request): Promise<Response> => {
    const url = urlOf(input);
    for (const [outpoint, answer] of Object.entries(answers)) {
      if ([ordBase, regtestOrdBase].some(base => url === `${base}/output/${outpoint}`)) {
        return json(answer.ord);
      }
      if ([cat21OrdBase, regtestCat21OrdBase].some(base => url === `${base}/output/${outpoint}`)) {
        return json(answer.cat21Ord);
      }
    }
    return Promise.resolve(new Response('not found', { status: 404 }));
  };
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function json(body: object): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  );
}
