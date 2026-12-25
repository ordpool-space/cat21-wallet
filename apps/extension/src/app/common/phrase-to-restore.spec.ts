import { describe, expect, it } from 'vitest';

import { compareStoredWallet } from './phrase-to-restore';

const FINGERPRINT = '73c5da0a';

function stored(id: string, type = 'software') {
  return {
    softwareKeys: { ids: [id], entities: { [id]: { id, type, encryptedSecretKey: 'ab' } } },
    wallets: { ids: [id], entities: { [id]: { fingerprint: id, type } } },
  };
}

describe('the stored wallet against the Secret Key that was entered', () => {
  it('is the same with the one software key of that fingerprint', () => {
    expect(compareStoredWallet(stored(FINGERPRINT), FINGERPRINT)).toBe('same');
  });

  it('is another one with the key of another fingerprint', () => {
    expect(compareStoredWallet(stored('e87a850b'), FINGERPRINT)).toBe('other');
  });

  const same = stored(FINGERPRINT);
  const ledger = { fingerprint: FINGERPRINT, type: 'ledger' };
  it.each([
    [
      'a Ledger alone',
      {
        softwareKeys: { ids: [], entities: {} },
        wallets: { ids: [FINGERPRINT], entities: { [FINGERPRINT]: ledger } },
      },
    ],
    [
      'a Ledger beside the key',
      { ...same, wallets: { ids: [FINGERPRINT, 'e87a850b'], entities: {} } },
    ],
    ['a key without a fingerprint yet', stored('00000000')],
    ['a key under its older name', stored('default')],
    ['the layout before `softwareKeys`', { keys: { ids: ['default'], entities: {} } }],
    ['an older Ledger beside it', { ...same, ledger: { bitcoin: {} } }],
    ['a state stored as text', JSON.stringify(same)],
    ['a key whose entry is missing', { ...same, softwareKeys: { ids: [FINGERPRINT] } }],
    ['nothing that can be read', null],
  ])('cannot be compared with %s', (_, root) => {
    expect(compareStoredWallet(root, FINGERPRINT)).toBe('unknown');
  });
});
