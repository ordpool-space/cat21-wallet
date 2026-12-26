import { unreadableRoots } from '@tests/unit/key-access-fixtures';
import { afterEach, describe, expect, it } from 'vitest';

import { coinTypeMap } from '@leather.io/bitcoin';

import type { SendOrder } from '@shared/cat21/send-order';

import { assertOrderInUse } from './order-in-use';

const ORDER: SendOrder = {
  rawTx: '',
  accountId: 'aabbccdd:3',
  isAccountNamedByRequest: false,
  unlockId: 'first',
  walletId: 'this wallet',
  networkId: 'testnet4',
  isNetworkNamedBySite: false,
  replacedTxid: null,
};

function rootWith({
  types = ['software'],
  networkId = 'testnet4',
  fingerprint = 'aabbccdd',
  highestAccountIndex = 3,
  accountIndex = 3,
} = {}) {
  const wallets = types.map((type, i) => [i, { type, fingerprint }]);
  return {
    wallets: { entities: Object.fromEntries(wallets) },
    networks: { currentNetworkId: networkId },
    chains: { stx: { [fingerprint]: { highestAccountIndex } } },
    keychains: {
      entities: {
        key: {
          descriptor: `[${fingerprint}/84'/${coinTypeMap.testnet}'/${highestAccountIndex}']xpub`,
        },
      },
    },
    active: { account: { fingerprint, accountIndex } },
  };
}

function check(
  root: unknown,
  current: string | null = 'first',
  order = ORDER,
  storedId: string | null = 'this wallet'
) {
  return assertOrderInUse(order, {
    readUnlockId: () => Promise.resolve(current),
    readWalletId: () => Promise.resolve(storedId),
    readRoot: () => Promise.resolve(root),
  });
}

describe('an order is sent only while the wallet stands behind it', () => {
  it('unlocked, with its wallet, its account and its network', async () => {
    await expect(check(rootWith())).resolves.toBeUndefined();
  });

  it('whichever account is active, when the request named the account', async () => {
    const named = { ...ORDER, isAccountNamedByRequest: true };
    await expect(check(rootWith({ accountIndex: 0 }), 'first', named)).resolves.toBeUndefined();
    // It names the account alone.
    const elsewhere = rootWith({ accountIndex: 0, networkId: 'mainnet' });
    await expect(check(elsewhere, 'first', named)).rejects.toMatchObject({
      reason: 'network-changed',
    });
  });

  it.each([
    ['another account of the same key', { accountIndex: 0 }],
    ['the same place on another key', { fingerprint: '11223344' }],
  ])('not once %s is active', async (_label, account) => {
    const root = rootWith();
    const active = { account: { ...root.active.account, ...account } };
    await expect(check({ ...root, active })).rejects.toMatchObject({ reason: 'account-changed' });
  });

  it('not while no account is active', async () => {
    const root = { ...rootWith(), active: { account: null } };
    await expect(check(root)).rejects.toMatchObject({ reason: 'account-changed' });
  });

  it('not when another wallet is stored while the order is looked at', async () => {
    let storedId = 'this wallet';
    const checking = assertOrderInUse(ORDER, {
      readRoot: () => Promise.resolve(rootWith()),
      readUnlockId() {
        storedId = 'another wallet';
        return Promise.resolve('first');
      },
      readWalletId: () => Promise.resolve(storedId),
    });
    await expect(checking).rejects.toMatchObject({ reason: 'wallet-changed' });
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

  it.each([
    ['another wallet is stored', 'this wallet', 'another wallet'],
    ['no wallet is stored', 'this wallet', null],
    ['the window did not know its wallet', null, 'this wallet'],
    ['nobody knows of any', null, null],
  ])('not when %s', async (_label, walletId, storedId) => {
    const order = { ...ORDER, walletId };
    for (const type of ['software', 'ledger']) {
      const same = rootWith({ types: [type] });
      await expect(check(same, 'first', order, storedId)).rejects.toMatchObject({
        reason: 'wallet-changed',
      });
    }
  });

  it('not once its wallet is gone', async () => {
    const other = rootWith({ fingerprint: '00000000' });
    await expect(check(other)).rejects.toMatchObject({ reason: 'account-changed' });
  });

  it.each(['software', 'ledger'])('not once its account is gone: %s', async type => {
    const fewer = rootWith({ types: [type], highestAccountIndex: 2 });
    await expect(check(fewer)).rejects.toMatchObject({ reason: 'account-changed' });
    const before = rootWith({ types: [type] });
    await expect(check(before)).resolves.toBeUndefined();
    const first = { ...ORDER, accountId: 'aabbccdd:0' };
    const { chains: _chains, keychains: _keychains, ...bare } = before;
    // A software wallet shows its first account whatever is stored about more.
    const answer = check({ ...bare, active: rootWith({ accountIndex: 0 }).active }, 'first', first);
    if (type === 'software') await expect(answer).resolves.toBeUndefined();
    else await expect(answer).rejects.toMatchObject({ reason: 'account-changed' });
  });

  describe('a Ledger has the account by a bitcoin key of its own', () => {
    async function isItsOwn(networkId: string, path: string) {
      const ledger = {
        ...rootWith({ types: ['ledger'], networkId, accountIndex: 0 }),
        keychains: { entities: { key: { descriptor: `[aabbccdd/${path}]xpub` } } },
      };
      const order = { ...ORDER, accountId: 'aabbccdd:0', networkId };
      try {
        await check(ledger, null, order);
        return true;
      } catch (err) {
        expect(err).toMatchObject({ reason: 'account-changed' });
        return false;
      }
    }
    const { mainnet, testnet } = coinTypeMap;
    afterEach(() => {
      Object.assign(coinTypeMap, { mainnet, testnet });
    });

    // One table says the coin type of a network, whatever it says.
    it.each([
      ['as it is', testnet],
      ['0 for the test networks', 0],
      ['1 for the test networks', 1],
    ])('with the coin types of the table: %s', async (_label, ofTestNetworks) => {
      Object.assign(coinTypeMap, { testnet: ofTestNetworks });
      for (const [networkId, own] of [
        ['mainnet', mainnet],
        ['testnet4', ofTestNetworks],
        ['signet', ofTestNetworks],
      ] as const) {
        const other = own === 0 ? 1 : 0;
        const answers = {
          payment: await isItsOwn(networkId, `84'/${own}'/0'`),
          ordinals: await isItsOwn(networkId, `86'/${own}'/0'`),
          otherCoinType: await isItsOwn(networkId, `84'/${other}'/0'`),
          stacks: await isItsOwn(networkId, "44'/5757'/0'/0/0"),
          otherPurpose: await isItsOwn(networkId, `49'/${own}'/0'`),
          tooDeep: await isItsOwn(networkId, `84'/${own}'/0'/0`),
        };
        expect({ networkId, ...answers }).toEqual({
          networkId,
          payment: true,
          ordinals: true,
          otherCoinType: false,
          stacks: false,
          otherPurpose: false,
          tooDeep: false,
        });
      }
    });
  });

  it('not on a network the wallet does not know', async () => {
    const order = { ...ORDER, networkId: 'gone', isNetworkNamedBySite: true };
    await expect(check(rootWith(), 'first', order)).rejects.toMatchObject({
      reason: 'network-changed',
    });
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

  it('not when the stored state cannot be understood', async () => {
    for (const [name, root] of await unreadableRoots()) {
      await expect(check(root), name).rejects.toMatchObject({ reason: 'storage-failed' });
    }
  });

  it('not when the storage cannot be read', async () => {
    function readRoot() {
      return Promise.reject(new Error('storage is gone'));
    }
    await expect(
      assertOrderInUse(ORDER, {
        readUnlockId: () => Promise.resolve('first'),
        readWalletId: () => Promise.resolve('this wallet'),
        readRoot,
      })
    ).rejects.toMatchObject({ reason: 'storage-failed' });
  });
});
