import { slotPorts } from 'ordpool-sdk/e2e/stack';
import { describe, expect, it } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

/**
 * The host port the pinned ordpool-sdk's regtest stack publishes rbitcoin's
 * Esplora HTTP API on in slot 0, so the wallet follows the SDK if it ever moves.
 */
const sdkRbitcoinHostPort = slotPorts(0).rbitcoin;

describe('the built-in regtest network', () => {
  it("reads the local regtest stack's rbitcoin, the Esplora API the wallet's bitcoin client speaks", () => {
    expect(defaultNetworksKeyedById.regtest.chain.bitcoin).toEqual({
      blockchain: 'bitcoin',
      bitcoinNetwork: 'regtest',
      mode: 'regtest',
      bitcoinUrl: `http://localhost:${sdkRbitcoinHostPort}`,
    });
  });
});

describe('devnet, the second name of regtest', () => {
  it('is regtest in everything but its id: name, servers and addresses', () => {
    const { devnet, regtest } = defaultNetworksKeyedById;
    expect(devnet.name).toBe(regtest.name);
    expect(devnet.chain.bitcoin).toEqual(regtest.chain.bitcoin);
  });
});
