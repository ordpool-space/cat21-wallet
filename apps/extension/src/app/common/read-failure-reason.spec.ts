import { describe, expect, it } from 'vitest';

import { readFailureReason } from './read-failure-reason';

/* HACK -- Cat21: a failed read's reason shows every URL as its origin only;
   path, query, fragment and credentials can name the account. */

const XPUB =
  'xpub6BuKrNqTrGfsy8VAAdUW2KCxbHywuSKjg7hZuAXERXDv7GfuxUgUWdVRKNsgujcwdjEHCjaXWouPKi1m5gMgdWX8JpRcyMkrSxPe4Da3Lx8';

describe('readFailureReason', () => {
  it.each([
    [
      'the Leather API error as it is built, a descriptor in the path',
      `Leather API (https://staging.api.leather.io/v1/utxos/wpkh(${XPUB})?network=mainnet): 503 Service Unavailable`,
      'Leather API (https://staging.api.leather.io): 503 Service Unavailable',
    ],
    [
      'a nested descriptor',
      `Leather API (https://api.leather.io/v1/utxos/sh(wpkh(${XPUB}))?network=mainnet): 503 x`,
      'Leather API (https://api.leather.io): 503 x',
    ],
    [
      'a descriptor cut off before its closing parenthesis',
      `request failed: https://api.leather.io/v1/utxos/wpkh(${XPUB}`,
      'request failed: https://api.leather.io',
    ],
    [
      'a query with no path',
      `GET https://api.leather.io?descriptor=${XPUB} failed`,
      'GET https://api.leather.io failed',
    ],
    [
      'a fragment with no path',
      `GET https://api.leather.io#${XPUB} failed`,
      'GET https://api.leather.io failed',
    ],
    [
      'an upper-case URL',
      `GET HTTPS://API.LEATHER.IO/v1/utxos/${XPUB} failed`,
      'GET https://api.leather.io failed',
    ],
    [
      'credentials in the URL',
      `GET https://user:pw@api.example.com/x/${XPUB} failed`,
      'GET https://api.example.com failed',
    ],
    [
      'an address URL followed by a colon',
      'GET http://localhost:3010/api/address/bcrt1qxyz/utxo: 404',
      'GET http://localhost:3010: 404',
    ],
    [
      'a URL followed by a comma and prose',
      'request to http://host:8080/addr/bc1qxyz, then failed.',
      'request to http://host:8080, then failed.',
    ],
    [
      'two URLs',
      'from https://a.example/x/1 and https://b.example/y/2.',
      'from https://a.example and https://b.example.',
    ],
    ['no URL', 'utxos: HTTP 503', 'utxos: HTTP 503'],
  ])('cuts %s to its origin', (_case, message, shown) => {
    expect(readFailureReason(message)).toBe(shown);
    expect(readFailureReason(message)).not.toContain('xpub');
  });
});
