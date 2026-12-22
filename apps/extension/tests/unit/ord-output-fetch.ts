import { type ClassifyOutpointOptions, Network } from 'ordpool-sdk/core';

/**
 * A `fetch` that answers `GET <index>/output/<outpoint>` the way the full ord
 * (`ord.ordpool.space`) and cat21-ord (`ord.cat21.space`) answer it, for the
 * outpoints given, and 404 for everything else. A spec stubs `fetch` with it
 * to run the real content scan (`classifyOutpointAt`) at its IO boundary.
 * cat21-network-reads-chain.spec.ts pins these answers against real ords.
 */

/** ord's `/output/<outpoint>` fields the content scan reads (`api::Output`). */
export interface OrdOutputAnswer {
  /** The output's address, null for a script without one; the scan refuses one off its network. */
  address: string | null;
  indexed: boolean;
  /** `null` from an ord without an inscription index. */
  inscriptions: string[] | null;
  /** `null` from an ord without a rune index; `{}` for "no runes". */
  runes: Record<string, unknown> | null;
  sat_ranges: [number, number][];
}

/** cat21-ord's `/output/<outpoint>` fields: `cats` is its renamed inscription list. */
export interface Cat21OrdOutputAnswer {
  address: string | null;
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

export const ordBase = 'https://ord.ordpool.space';
export const cat21OrdBase = 'https://ord.cat21.space';

/** The production indexes with the mainnet content scan, as the wallet reads them on mainnet. */
export const mainnetIndexes = {
  ordApiUrl: ordBase,
  cat21OrdApiUrl: cat21OrdBase,
  contentScan: { network: Network.Mainnet },
} satisfies ClassifyOutpointOptions;

/** The regtest indexes with the rare palindrome check on, as a build that sets it 'on' reads them. */
export const regtestPalindromesOnIndexes = {
  ordApiUrl: ordBase,
  cat21OrdApiUrl: cat21OrdBase,
  contentScan: { network: Network.Regtest, rarePalindromes: 'on' },
} satisfies ClassifyOutpointOptions;

export function ordOutputFetch(answers: Record<string, OutputAnswers>) {
  return (input: string | URL | Request): Promise<Response> => {
    const url = urlOf(input);
    for (const [outpoint, answer] of Object.entries(answers)) {
      if (url === `${ordBase}/output/${outpoint}`) return json(answer.ord);
      if (url === `${cat21OrdBase}/output/${outpoint}`) return json(answer.cat21Ord);
    }
    const outpoint = url.slice(url.lastIndexOf('/') + 1);
    return Promise.resolve(
      new Response(`output ${outpoint} not found`, {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    );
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
