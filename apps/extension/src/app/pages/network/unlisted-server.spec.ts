import { describe, expect, it } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { unlistedServerNote } from './unlisted-server';

describe('the note at the server of a network', () => {
  it.each(Object.values(defaultNetworksKeyedById))('is none for the built-in $id', network => {
    expect(unlistedServerNote(network.chain.bitcoin)).toBeNull();
  });

  it('is none for a server on this computer', () => {
    expect(
      unlistedServerNote({ bitcoinNetwork: 'signet', bitcoinUrl: 'http://127.0.0.1:3999/api' })
    ).toBeNull();
  });

  it('says that the wallet does not use any other server', () => {
    expect(
      unlistedServerNote({ bitcoinNetwork: 'mainnet', bitcoinUrl: 'https://node.example.org/api' })
    ).toBe(
      "This server is not on the wallet's list, so the wallet does not use it. You can enter a server on this computer instead, at http://localhost or http://127.0.0.1."
    );
  });
});
