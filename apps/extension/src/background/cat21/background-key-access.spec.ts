import { describe, it } from 'vitest';

// Spec stubs for B-31 (docs/plans/2026-12-12-001-feat-b31-agent-trading-plan.md,
// "The background runs the agent, without a popup"): the autonomous signer and the
// read API in the background. Proven elsewhere: the agent surface starts in the real
// extension (tests/specs/cat21/native-host-boot.spec.ts, init-background-services.spec.ts,
// decode-wallet-probe-state.spec.ts); key access (key-access.spec.ts and the
// "key access is the one place" block of architecture.spec.ts); the signer's input
// list, its refusals of foreign and unnamed own inputs, its booking before the
// keys and its typed errors (background-signer.spec.ts); autonomous calls run in
// the background with no window while manual ones keep the confirm dialog
// (attach-native-host-to-popup-relay.spec.ts), and a call refused for a locked
// wallet, a missing policy or agent mode off decrypts nothing
// (background-agent-call.spec.ts).

describe('key access', () => {
  it.todo('serves a read tool only after the call is proven to come from the NMH port');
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
  it.todo(
    'the cost of one read (seed decryption plus PBKDF2) is measured, and a per-connection rate limit holds if needed'
  );
  it.todo('answers with the same UtxosService and cat protection as the popup');
  it.todo('never reports a cat UTXO as available');
});
