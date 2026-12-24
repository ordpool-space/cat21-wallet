import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Changes = Record<string, { oldValue?: unknown; newValue?: unknown }>;

// Every test loads the modules anew, which takes its time on a slow machine.
vi.setConfig({ hookTimeout: 30_000 });

const KEY = new Uint8Array(32).fill(1);
const PAYMENT = btc.p2wpkh(pubECDSA(KEY));

function transaction(value = 9_000n) {
  const tx = new btc.Transaction();
  tx.addInput({
    txid: 'aa'.repeat(32),
    index: 1,
    witnessUtxo: { script: PAYMENT.script, amount: 10_000n },
  });
  tx.addOutput({ script: PAYMENT.script, amount: value });
  return tx;
}

/** The transaction as it is sent: signed and finished. */
function finished(value?: bigint) {
  const tx = transaction(value);
  tx.sign(KEY);
  tx.finalize();
  return hex.encode(tx.extract());
}

const SIGNED_FOR = {
  accountId: 'aabbccdd:1',
  isAccountNamedByRequest: false,
  networkId: 'mainnet',
  isNetworkNamedBySite: false,
};

let listeners: ((changes: Changes, area: string) => void)[];
let window: typeof import('./unlock-id');

beforeEach(async () => {
  listeners = [];
  vi.resetModules();
  vi.stubGlobal('chrome', {
    storage: { onChanged: { addListener: (listener: () => void) => listeners.push(listener) } },
  });
  window = await import('./unlock-id');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function storageSays(oldValue: unknown, newValue: unknown, area = 'session') {
  for (const listener of listeners) listener({ walletUnlockId: { oldValue, newValue } }, area);
}

describe('the unlock a transaction was signed in', () => {
  it('is the one the window has when it signs', () => {
    window.keepUnlockId('first');
    window.noteSigning(transaction().toPSBT(), SIGNED_FOR);
    expect(window.unlockIdOf(finished())).toBe('first');
    expect(listeners).toHaveLength(1);
  });

  it('is known for a transaction that carries data in an output too', () => {
    const tx = new btc.Transaction({ allowUnknownOutputs: true });
    tx.addInput({
      txid: 'aa'.repeat(32),
      index: 1,
      witnessUtxo: { script: PAYMENT.script, amount: 10_000n },
    });
    tx.addOutput({ script: btc.Script.encode(['RETURN', new Uint8Array([1, 2])]), amount: 0n });
    window.keepUnlockId('first');
    window.noteSigning(tx.toPSBT(), SIGNED_FOR);
    tx.sign(KEY);
    tx.finalize();
    expect(window.unlockIdOf(hex.encode(tx.extract()))).toBe('first');
  });

  it('is none for another transaction, and none without a key in the session', () => {
    window.keepUnlockId('first');
    window.noteSigning(transaction().toPSBT(), SIGNED_FOR);
    expect(window.unlockIdOf(finished(8_000n))).toBeNull();
    window.keepUnlockId(undefined);
    window.noteSigning(transaction().toPSBT(), SIGNED_FOR);
    expect(window.unlockIdOf(finished())).toBeNull();
  });

  it('stays that one when the wallet is unlocked again in this window', () => {
    window.keepUnlockId('first');
    window.noteSigning(transaction().toPSBT(), SIGNED_FOR);
    window.keepUnlockId('second');
    expect(window.unlockIdOf(finished())).toBe('first');
    window.noteSigning(transaction().toPSBT(), SIGNED_FOR);
    expect(window.unlockIdOf(finished())).toBe('second');
  });

  it('goes over to the next one when another window unlocks with no lock in between', () => {
    window.keepUnlockId('first');
    window.noteSigning(transaction().toPSBT(), SIGNED_FOR);
    storageSays('first', 'second');
    expect(window.unlockIdOf(finished())).toBe('second');
    window.noteSigning(transaction(8_000n).toPSBT(), SIGNED_FOR);
    expect(window.unlockIdOf(finished(8_000n))).toBe('second');
  });

  it('goes with the account and the network, of the last signature', () => {
    expect(window.signedForIn(finished())).toBeNull();
    window.noteSigning(transaction().toPSBT(), SIGNED_FOR);
    expect(window.signedForIn(finished())).toEqual(SIGNED_FOR);
    expect(window.signedForIn(finished(8_000n))).toBeNull();
    const later = { ...SIGNED_FOR, accountId: 'aabbccdd:2' };
    window.noteSigning(transaction().toPSBT(), later);
    storageSays('first', undefined);
    expect(window.signedForIn(finished())).toEqual(later);
  });

  it('ends with the lock, whatever comes after', () => {
    window.keepUnlockId('first');
    window.noteSigning(transaction().toPSBT(), SIGNED_FOR);
    storageSays('first', undefined);
    storageSays(undefined, 'second');
    storageSays('second', 'third');
    expect(window.unlockIdOf(finished())).toBeNull();
  });

  it('stays when the window missed the lock, so what it signed is not sent any more', () => {
    window.keepUnlockId('first');
    window.noteSigning(transaction().toPSBT(), SIGNED_FOR);
    storageSays('second', 'third');
    storageSays('first', 'second', 'local');
    expect(window.unlockIdOf(finished())).toBe('first');
  });
});
