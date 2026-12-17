/**
 * The wallet's reads of cats from cat21-ord, in cat ids.
 *
 * A cat is not an inscription: one transaction mints one cat, so a cat's id
 * is its mint txid (`CatId`, 64 hex characters, no suffix). cat21-ord stores
 * a cat in ord's inscription tables and keys it `<txid>i0`. The extension
 * converts between the two only here, with the SDK's `cat21OrdKeyOfCat` /
 * `catIdOfCat21OrdKey`; every other module asks for and receives a `CatId`.
 * The architecture spec fails on any other module that calls the client's
 * cat reads or spells the key.
 */
import { type CatId, cat21OrdKeyOfCat, catIdOfCat21OrdKey } from 'ordpool-sdk/core';

import {
  type Cat21OrdApiClient,
  type OrdCat21,
  mapOrdCat21ToCat21Asset,
} from '@leather.io/services';

interface Cat21OrdReadOptions {
  signal?: AbortSignal;
  skipCache?: boolean;
}

/** The fields of a cat21-ord cat record the wallet reads. */
type Cat21OrdCatFields =
  | 'number'
  | 'satpoint'
  | 'address'
  | 'content_type'
  | 'height'
  | 'fee'
  | 'weight'
  | 'value'
  | 'block_hash'
  | 'timestamp';

/** A cat as cat21-ord describes it, named by its cat id. */
export type Cat21OrdCat = Pick<OrdCat21, Cat21OrdCatFields> & { catId: CatId };

function withCatId(cat: OrdCat21): Cat21OrdCat {
  return {
    catId: catIdOfCat21OrdKey(cat.id),
    number: cat.number,
    satpoint: cat.satpoint,
    address: cat.address,
    content_type: cat.content_type,
    height: cat.height,
    fee: cat.fee,
    weight: cat.weight,
    value: cat.value,
    block_hash: cat.block_hash,
    timestamp: cat.timestamp,
  };
}

/**
 * The cat `catId`, read from cat21-ord. An answer about another cat throws:
 * a transfer moves the coin this answer names, and no name list checks it.
 */
export async function fetchCatById(
  client: Pick<Cat21OrdApiClient, 'fetchCat21'>,
  catId: CatId,
  options?: Cat21OrdReadOptions
): Promise<Cat21OrdCat> {
  const cat = withCatId(await client.fetchCat21(cat21OrdKeyOfCat(catId), options));
  if (cat.catId !== catId) {
    throw new Error(`cat21-ord answered cat ${cat.catId} when asked for cat ${catId}`);
  }
  return cat;
}

/** The cat with cat number `catNumber`, read from cat21-ord. */
export async function fetchCatByNumber(
  client: Pick<Cat21OrdApiClient, 'fetchCat21'>,
  catNumber: number,
  options?: Cat21OrdReadOptions
): Promise<Cat21OrdCat> {
  if (!Number.isSafeInteger(catNumber) || catNumber < 0) {
    throw new TypeError(`A cat number is a whole number from 0; got ${String(catNumber)}`);
  }
  return withCatId(await client.fetchCat21(String(catNumber), options));
}

/** The HTTP status an error from the cat21-ord client carries, or null. */
function httpStatusOf(err: unknown): number | null {
  if (typeof err !== 'object' || err === null || !('response' in err)) return null;
  const { response } = err;
  if (typeof response !== 'object' || response === null || !('status' in response)) return null;
  return typeof response.status === 'number' ? response.status : null;
}

/**
 * The cat with cat number `catNumber`, or null when cat21-ord answers that it
 * has no such cat (404). Any other failure throws: a failed read is never
 * an unknown cat.
 */
export async function findCatByNumber(
  client: Pick<Cat21OrdApiClient, 'fetchCat21'>,
  catNumber: number,
  options?: Cat21OrdReadOptions
): Promise<Cat21OrdCat | null> {
  try {
    return await fetchCatByNumber(client, catNumber, options);
  } catch (err) {
    if (httpStatusOf(err) === 404) return null;
    throw err;
  }
}

/** The ids of the cats at `address`, as cat21-ord lists them. */
export async function fetchCatIdsAtAddress(
  client: Pick<Cat21OrdApiClient, 'fetchAddressCat21s'>,
  address: string,
  options?: Cat21OrdReadOptions
): Promise<CatId[]> {
  const { cats } = await client.fetchAddressCat21s(address, options);
  return cats.map(catIdOfCat21OrdKey);
}

/**
 * The ids of the cats at `address`, leaving out any entry of cat21-ord's
 * list that is not a cat key: for a read that serves one row per cat (the
 * agent's open bids), where one bad entry must not hide the other cats.
 */
export async function fetchCatIdsAtAddressSkippingOthers(
  client: Pick<Cat21OrdApiClient, 'fetchAddressCat21s'>,
  address: string,
  options?: Cat21OrdReadOptions
): Promise<CatId[]> {
  const { cats } = await client.fetchAddressCat21s(address, options);
  return cats.flatMap(key => {
    try {
      return [catIdOfCat21OrdKey(key)];
    } catch {
      return [];
    }
  });
}

/** The ids of the cats on the output `outpoint` (`<txid>:<vout>`), as cat21-ord lists them. */
export async function fetchCatIdsAtOutput(
  client: Pick<Cat21OrdApiClient, 'fetchOutput'>,
  outpoint: string,
  options?: Cat21OrdReadOptions
): Promise<CatId[]> {
  const { cats } = await client.fetchOutput(outpoint, options);
  return cats.map(catIdOfCat21OrdKey);
}

/**
 * The cat's picture as a data URI, drawn locally by the collectibles layer
 * (`mapOrdCat21ToCat21Asset`), which reads the record in cat21-ord's own
 * shape; empty when the cat cannot be drawn.
 */
export function catThumbnailSrc({ catId, ...rest }: Cat21OrdCat): string {
  return mapOrdCat21ToCat21Asset({ ...rest, id: cat21OrdKeyOfCat(catId) }).thumbnailSrc ?? '';
}
