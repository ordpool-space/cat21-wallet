import { describe, expect, it } from 'vitest';

import type { SendOrder } from '@shared/cat21/send-order';

import { assertOrderInUse } from './order-in-use';

const ORDER: SendOrder = {
  rawTx: '',
  accountId: 'aabbccdd:3',
  unlockId: 'first',
  networkId: 'testnet4',
  isNetworkNamedBySite: false,
  isReplacement: false,
};

function rootWith({ types = ['software'], networkId = 'testnet4', fingerprint = 'aabbccdd' } = {}) {
  const wallets = types.map((type, i) => [i, { type, fingerprint }]);
  return {
    wallets: { entities: Object.fromEntries(wallets) },
    networks: { currentNetworkId: networkId },
    active: { account: { fingerprint, accountIndex: 0 } },
  };
}

function check(root: unknown, current: string | null = 'first', order = ORDER) {
  return assertOrderInUse(order, {
    readUnlockId: () => Promise.resolve(current),
    readRoot: () => Promise.resolve(root),
  });
}

describe('an order is sent only while the wallet stands behind it', () => {
  it('unlocked, with its wallet and on its network, whichever account is active', async () => {
    await expect(check(rootWith())).resolves.toBeUndefined();
  });

  it('not while the wallet is locked, unless all of it is on a Ledger', async () => {
    await expect(check(rootWith(), null)).rejects.toMatchObject({ reason: 'locked' });
    await expect(check(rootWith({ types: ['ledger', 'software'] }), null)).rejects.toMatchObject({
      reason: 'locked',
    });
    await expect(check(rootWith({ types: ['ledger'] }), null)).resolves.toBeUndefined();
    await expect(check(undefined, null)).rejects.toMatchObject({ reason: 'locked' });
  });

  it.each([
    ['the wallet was locked and unlocked in between', 'first', 'second'],
    ['the order names no unlock', null, 'first'],
    ['nobody knows since when the wallet is unlocked', null, null],
  ])('not when %s', async (_label, unlockId, current) => {
    const order = { ...ORDER, unlockId };
    await expect(check(rootWith(), current, order)).rejects.toMatchObject({ reason: 'locked' });
    const both = rootWith({ types: ['ledger', 'software'] });
    await expect(check(both, current, order)).rejects.toMatchObject({ reason: 'locked' });
    const ledger = rootWith({ types: ['ledger'] });
    await expect(check(ledger, current, order)).resolves.toBeUndefined();
  });

  it('not once its wallet is gone', async () => {
    const other = rootWith({ fingerprint: '00000000' });
    await expect(check(other)).rejects.toMatchObject({ reason: 'account-changed' });
  });

  it('not on another network than the one that is set, unless the site named it', async () => {
    const elsewhere = rootWith({ networkId: 'mainnet' });
    await expect(check(elsewhere)).rejects.toMatchObject({ reason: 'network-changed' });
    const named = { ...ORDER, isNetworkNamedBySite: true };
    await expect(check(elsewhere, 'first', named)).resolves.toBeUndefined();
    // An unknown one reads as mainnet, but it is not.
    const unknown = { ...ORDER, networkId: 'mainnet' };
    await expect(check(rootWith({ networkId: 'gone' }), 'first', unknown)).rejects.toMatchObject({
      reason: 'network-changed',
    });
  });

  it('not when the storage cannot be read', async () => {
    function readRoot() {
      return Promise.reject(new Error('storage is gone'));
    }
    await expect(
      assertOrderInUse(ORDER, { readUnlockId: () => Promise.resolve('first'), readRoot })
    ).rejects.toMatchObject({ reason: 'storage-failed' });
  });
});
