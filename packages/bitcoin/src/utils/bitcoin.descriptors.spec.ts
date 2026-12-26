import { HDKey } from '@scure/bip32';
import { describe, expect, it } from 'vitest';

import { HD_KEY_VERSIONS_BY_NETWORK } from '@leather.io/constants';
import { deriveBip39SeedFromMnemonic } from '@leather.io/crypto';
import { testMnemonic } from '@leather.io/test-config';

import {
  deriveAddressAt,
  deriveAddressesFromDescriptor,
  extractXpubFromDescriptor,
} from './bitcoin.descriptors';

const mainnetXpub =
  'xpub6D4nuUzLPukRYKmb6ZYxo5khwLJXHarYQutgauqv8UkAVV8NHw23UZPDoXdJZDqv5hHiyh55jCER2KuYt2a7Egnoj7TF8u7scsJbJPeCneM';

async function deriveTestnetAccountTpub(path: string) {
  const rootKeychain = HDKey.fromMasterSeed(
    await deriveBip39SeedFromMnemonic(testMnemonic),
    HD_KEY_VERSIONS_BY_NETWORK.testnet
  );
  return rootKeychain.derive(path).publicExtendedKey;
}

describe(extractXpubFromDescriptor.name, () => {
  it('should extract xpub encoded keys', () => {
    expect(extractXpubFromDescriptor(`wpkh(${mainnetXpub})`)).toEqual(mainnetXpub);
  });

  it('should extract tpub encoded keys', async () => {
    const tpub = await deriveTestnetAccountTpub("m/84'/1'/0'");
    expect(tpub.startsWith('tpub')).toBeTruthy();
    expect(extractXpubFromDescriptor(`wpkh(${tpub})`)).toEqual(tpub);
  });

  it('should throw on invalid descriptors', () => {
    expect(() => extractXpubFromDescriptor('wpkh(invalid)')).toThrow();
  });
});

describe(deriveAddressesFromDescriptor.name, () => {
  it('should derive mainnet addresses from an xpub descriptor', () => {
    const results = deriveAddressesFromDescriptor({
      accountDescriptor: `wpkh(${mainnetXpub})`,
      network: 'mainnet',
    });
    expect(results).toHaveLength(2);
    results.forEach(result => expect(result.address.startsWith('bc1q')).toBeTruthy());
  });

  it('should derive regtest native segwit addresses from a tpub descriptor', async () => {
    const tpub = await deriveTestnetAccountTpub("m/84'/1'/0'");
    const results = deriveAddressesFromDescriptor({
      accountDescriptor: `wpkh(${tpub})`,
      network: 'regtest',
    });
    expect(results).toHaveLength(2);
    results.forEach(result => expect(result.address.startsWith('bcrt1q')).toBeTruthy());
    // HACK -- Cat21: ADR-7 pins coin-type=0 across every network; the
    // derived path is reported as m/84'/0'/0'/0/0 even though the tpub
    // input was derived at m/84'/1' (the descriptor's reported path is
    // computed from our coinType map, not the input xpub's encoding).
    expect(results[0].path).toEqual("m/84'/0'/0'/0/0");
  });

  it('should derive regtest taproot addresses from a tpub descriptor', async () => {
    const tpub = await deriveTestnetAccountTpub("m/86'/1'/0'");
    const results = deriveAddressesFromDescriptor({
      accountDescriptor: `tr(${tpub})`,
      network: 'regtest',
    });
    expect(results).toHaveLength(2);
    results.forEach(result => expect(result.address.startsWith('bcrt1p')).toBeTruthy());
  });
});

/* HACK -- Cat21: one address by chain and index, the same as the batch
   derivation yields at that place. */
describe(deriveAddressAt.name, () => {
  const chains: (0 | 1)[] = [0, 1];

  it.each(['wpkh', 'tr'])('matches deriveAddressesFromDescriptor for %s on both chains', kind => {
    const accountDescriptor = `${kind}(${mainnetXpub})`;
    const batch = deriveAddressesFromDescriptor({
      accountDescriptor,
      network: 'mainnet',
      limit: 3,
    });
    // The batch interleaves receive and change per index: [r0, c0, r1, c1, r2, c2].
    for (const addressIndex of [0, 1, 2]) {
      for (const changeIndex of chains) {
        expect(
          deriveAddressAt({ accountDescriptor, network: 'mainnet', changeIndex, addressIndex })
        ).toEqual(batch[addressIndex * 2 + changeIndex]);
      }
    }
  });

  it('puts the chain and the index into the path', () => {
    const result = deriveAddressAt({
      accountDescriptor: `wpkh(${mainnetXpub})`,
      network: 'mainnet',
      changeIndex: 1,
      addressIndex: 7,
    });
    expect(result.path).toMatch(/\/1\/7$/);
  });
});
