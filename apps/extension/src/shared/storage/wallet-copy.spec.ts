/**
 * @test-kind unit
 * Real:   wallet-copy.ts
 * Faked:  IndexedDB, as far as the calls go
 * Proves: what the copy holds, and that it loses no wallet nobody named
 */
import { describe, it } from 'vitest';

import type { CopyRecord, WalletCopy } from './wallet-copy';

const fieldsOfARecord: Record<keyof CopyRecord, string> = {
  version: 'the number of its layout',
  wallet: 'the salt, the fingerprint and the encrypted Secret Key',
  gone: 'the names of the wallets that are gone',
};
const calls: (keyof WalletCopy)[] = ['read', 'write', 'empty'];

describe('what is in the copy', () => {
  it.todo(`is ${Object.values(fieldsOfARecord).join(', and ')}, nothing else`);
  it.todo('has the name of the stored wallet, for every state of stored-states.json with a key');
  it.todo('is nothing for a Ledger, and only the Secret Key for a state that holds both');
});

describe('the database of the copy', () => {
  describe.each(calls)('asked to %s', () => {
    it.todo('ends in time, also when the browser never answers');
  });
  it.todo('answers a write only once the record was read back');
  it.todo('takes a write back that does not end in time');
  it.todo('is not known when it does not answer or fails, which is not the same as empty');
  it.todo('is unreadable with all of its content when the record is not one');
  it.todo('is unreadable when only its list is, and names the wallet that can still be read');
  it.todo('is of a newer version when its number is higher, whatever else is in it');
  it.todo('is unreadable, not of a newer version, when it has no number');
  it.todo('is neither written nor emptied while it holds a wallet the caller did not name');
  it.todo('is neither written nor emptied nor deleted while unreadable, unless the caller says so');
  it.todo('is neither written nor emptied nor deleted while its record is of a newer version');
  it.todo('is written and emptied with the strictest durability');
  it.todo('answers that it is empty only once that was read back');
  it.todo('keeps the list when the wallet is taken out');
  it.todo('is deleted when the wallet the caller named cannot be taken out');
  it.todo('fails to empty when it can be neither written nor deleted');
  it.todo('is opened by this one file only');
});
