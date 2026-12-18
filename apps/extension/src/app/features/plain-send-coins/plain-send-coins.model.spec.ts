import { describe, it } from 'vitest';

// Spec stubs: one module decides what a plain BTC send may spend (HQ "Never let
// a user spend an asset to the miners by accident"). Shape: `PlainSendCoins`
// in `plain-send-coins.types.ts`.

describe('planPlainSendCoins on a network with content indexes', () => {
  it.todo('spends a payment coin that scanned clean');
  it.todo('keeps out an inscription, rune, rare sat and cat coin on the payment address');
  it.todo('keeps out every taproot coin, clean or not');
  it.todo('keeps out a coin whose scan failed or that ord has not indexed, as unknown');
  it.todo('keeps out a has-assets coin whose assets the scan cannot name, as unknown');
  it.todo('is checking, and spends nothing of a coin, while that coin scans');
  it.todo('spends nothing while the coin set loads or could not be read');
  it.todo('splits a mix of clean, asset, unknown and scanning coins');
});

describe('planPlainSendCoins on a network without content indexes', () => {
  it.todo('spends every payment coin, unchecked, never labelled clean');
  it.todo('keeps out every taproot coin there too');
});

describe('the per-network endpoint map', () => {
  it.todo('names endpoints for mainnet and regtest, none for testnet and signet');
});

describe('signedInputContent', () => {
  it.todo('names the assets of a scanned input');
  it.todo('says the content is unknown for a failed scan');
  it.todo('says the input cannot be checked on a network without indexes');
});
