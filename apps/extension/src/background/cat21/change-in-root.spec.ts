import { storedRoot } from '@tests/unit/stored-root';
import { describe, expect, it } from 'vitest';

import { changeInRoot } from './change-in-root';

const FOR = {
  accountId: '00000000:0',
  networkId: 'mainnet',
  isAccountNamedByRequest: false,
  isNetworkNamedBySite: false,
};

describe('the account in the stored state', () => {
  it('is the first one while none is set', () => {
    expect(changeInRoot({ ...storedRoot(), active: { account: null } }, FOR)).toBeNull();
  });

  it.each([
    ['no word about it', {}],
    ['no index', { account: { fingerprint: '00000000' } }],
    ['an index below zero', { account: { fingerprint: '00000000', accountIndex: -1 } }],
    ['no fingerprint', { account: { fingerprint: '', accountIndex: 0 } }],
  ])('is nobody with %s', (_label, active) => {
    expect(changeInRoot({ ...storedRoot(), active }, FOR)).toBe('account-changed');
  });
});
