import { describe, it } from 'vitest';

// Spec stubs for B-31 (docs/plans/2026-12-12-001-feat-b31-agent-trading-plan.md,
// "The background runs the agent, without a popup"): the agent surface starts in
// the real extension, and key access, the autonomous signer and the read API run
// in the background.

describe('the agent surface starts in the background', () => {
  it.todo('initialises the services container in the background without the popup');
  it.todo('starts the native host connection at service-worker start in the real extension');
  it.todo('decodes the stored wallet state in the object form redux-persist writes');
  it.todo('the decoder specs take that form from a captured persist:root of a regtest run');
});

describe('key access', () => {
  it.todo('is the only background module that reads the value of encryptionKey');
  it.todo('the seed decryption is imported only by the popup session restore and key access');
  it.todo('serves a read tool only after the call is proven to come from the NMH port');
  it.todo(
    'hands a read tool only public values: addresses, descriptors without private parts, balances'
  );
  it.todo('keeps no account, key, seed or descriptor after the call, in module state or a closure');
  it.todo('overwrites key bytes with fill(0) after use where the SDK allows');
  it.todo('turns SDK and decryption errors into typed errors without their raw text');
  it.todo('answers locked while chrome.storage.session holds no encryptionKey');
  it.todo('leaves chrome.storage.session at its default access level, trusted contexts');
});

describe('the autonomous signer', () => {
  it.todo(
    'decrypts only after NMH origin, active agent mode, policy and limits pass and the wallet is unlocked'
  );
  it.todo('never calls the decryption for a call refused by policy, limit or agent mode off');
  it.todo(
    'signs one call at a time: two concurrent calls just under the remaining limit, exactly one passes'
  );
  it.todo(
    'after a lock during a call, the next call is locked and the running one keeps nothing past its end'
  );
  it.todo(
    'opens no window in autonomous mode: chrome.windows.create and tabs.create are not called'
  );
  it.todo('the manual mode over MCP still opens the confirm dialog');
  it.todo('refuses a Ledger account with a typed error');
  it.todo('no error text and no log line contains a seed or a key');
});

describe('nothing outside the NMH port reaches it', () => {
  it.todo(
    'a message from a content script or a web page reaches neither key access nor the signer'
  );
  it.todo('a message from a content script or a web page gets no addresses, balances or cats');
  it.todo('the manifest host list stays the fixed list');
});

describe('the read API', () => {
  it.todo('answers with the same UtxosService and cat protection as the popup');
  it.todo('never reports a cat UTXO as available');
});
