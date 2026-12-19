import { describe, it } from 'vitest';

describe('scanDescriptor: nothing on the wire but one address per request', () => {
  it.todo(
    'for the e2e xpubs, every URL and header carries no xpub, no descriptor and no X-Client-ID; host is bitcoinUrl, path /address/<one address>/(txs|utxo)'
  );
});

describe('scanDescriptor: gap limit 20 per chain', () => {
  it.todo('used at 0 and 19: both found, the scan asks up to 39');
  it.todo('used at 0 and 21: index 21 is never asked');
  it.todo('an index-0-only descriptor costs 41 discovery requests');
  it.todo('a refresh asks the used addresses plus the first unused one per chain, and moves on');
});

describe('scanDescriptor: fail closed', () => {
  it.todo('the Nth request answering 429, 503 or bad JSON rejects the whole scan');
  it.todo('a failed scan contacts no other host and hands out no partial set');
});

describe('account ownership', () => {
  it.todo(
    'a tx spending two wallet addresses has both inputs owned, and getOutboundUtxos returns both'
  );
});

describe('dedupe by outpoint', () => {
  it.todo(
    'confirmed plus unconfirmed copy of one outpoint: one coin, the confirmed one, counted once, probed once (needs the SDK helper to keep the confirmed copy)'
  );
});
