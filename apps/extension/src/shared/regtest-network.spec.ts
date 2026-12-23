import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

/**
 * The host port the pinned ordpool-sdk's regtest stack publishes electrs'
 * Esplora HTTP API on, read from its compose file (`E2E_ELECTRS_HOST_PORT`,
 * the default of slot 0), so the wallet follows the SDK if it ever moves.
 */
function sdkElectrsHostPort(): string {
  const compose = readFileSync(
    join(__dirname, '../../node_modules/ordpool-sdk/e2e/docker-compose.regtest.yml'),
    'utf8'
  );
  const match = /\$\{E2E_ELECTRS_HOST_PORT:-(\d+)\}:3000/u.exec(compose);
  if (!match) throw new Error('the SDK compose file names no electrs host port');
  return match[1];
}

describe('the built-in regtest network', () => {
  it("reads the local regtest stack's electrs, the Esplora API the wallet's bitcoin client speaks", () => {
    expect(defaultNetworksKeyedById.regtest.chain.bitcoin).toEqual({
      blockchain: 'bitcoin',
      bitcoinNetwork: 'regtest',
      mode: 'regtest',
      bitcoinUrl: `http://localhost:${sdkElectrsHostPort()}`,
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
