import { describe, expect, it } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { hasDollarValue } from './dollar-value';

/* HACK -- Cat21: whether a network's coins are shown with a value in dollars,
   for every network the wallet comes with. */

const networks = [
  ['mainnet', true],
  ['testnet', false],
  ['testnet4', false],
  ['signet', false],
  ['regtest', true],
  ['devnet', true],
  ['sbtcDevenv', true],
  ['sbtcTestnet', true],
] as const;

describe('hasDollarValue', () => {
  it.each(networks)('%s: %s', (id, expected) => {
    expect(hasDollarValue(defaultNetworksKeyedById[id].chain.bitcoin.mode)).toBe(expected);
  });

  it('is decided above for every network the wallet comes with', () => {
    expect(networks.map(([id]) => id).sort()).toEqual(Object.keys(defaultNetworksKeyedById).sort());
  });
});
