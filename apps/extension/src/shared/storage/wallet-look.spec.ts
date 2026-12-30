import { storedLedgerRoot, storedRoot } from '@tests/unit/stored-root';
import { describe, expect, it } from 'vitest';

import { fingerprintOf, lookForSender, lookForWallet } from './wallet-look';
import { walletIdOf } from './wallet-of-window';

const WORDS = 'aabbccdd';
const OTHER_WORDS = '11223344';
const root = storedRoot({ fingerprint: WORDS });
const newPassword = storedRoot({ fingerprint: WORDS, wallet: 'two' });
const withoutWallet = {
  ...root,
  softwareKeys: { ids: [], entities: {} },
  wallets: { ids: [], entities: {} },
};

it('the fingerprint is the first part of an account', () => {
  expect(fingerprintOf(`${WORDS}:3`)).toBe(WORDS);
});

it('a new password changes the name of the wallet, not its fingerprint', () => {
  expect(walletIdOf(newPassword)).not.toBe(walletIdOf(root));
  expect(lookForWallet(newPassword, WORDS)).toBe('stored');
});

describe('the wallet of a fingerprint', () => {
  it.each([
    ['stored', 'its words are stored', root],
    ['stored', 'it is on a Ledger', storedLedgerRoot({ fingerprint: WORDS })],
    ['gone', 'other words are stored', storedRoot({ fingerprint: OTHER_WORDS })],
    ['gone', 'nothing is stored', undefined],
    ['gone', 'the state holds no wallet', withoutWallet],
    ['unknown', 'no unlock found the fingerprint out', storedRoot({ fingerprint: '00000000' })],
    ['unknown', 'the state is a text', JSON.stringify(root)],
    ['unknown', 'the state has no wallets', { ...root, wallets: undefined }],
    ['unknown', 'the list of wallets is empty', { ...root, wallets: { entities: {} } }],
    ['unknown', 'a wallet has no fingerprint', { ...root, wallets: { entities: { a: {} } } }],
    ['unknown', 'a wallet is a text', { ...root, wallets: { entities: { a: 'text' } } }],
  ])('is %s when %s', (look, _label, stored) => {
    expect(lookForWallet(stored, WORDS)).toBe(look);
  });
});

describe('the wallet of the own sends', () => {
  const [own, other] = [WORDS, OTHER_WORDS].map(words => ({ accountId: `${words}:0` }));
  it.each([
    ['stored', 'one is of it', { sends: [other, own] }],
    ['gone', 'all are of other words', { sends: [other, other] }],
    ['gone', 'there is none', { sends: [] }],
    ['unknown', 'one names no account', { sends: [other, {}] }],
    ['unknown', 'they are no list', { sends: 'text' }],
    ['unknown', 'the entry is a text', 'text'],
  ])('is %s when %s', (look, _label, ownSends) => {
    expect(lookForSender(root, ownSends)).toBe(look);
  });

  it('is gone when no wallet is stored, whatever the entry holds', () => {
    expect(lookForSender(undefined, 'text')).toBe('gone');
  });
});
