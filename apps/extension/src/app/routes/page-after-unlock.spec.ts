/**
 * @test-kind unit
 * Real:   the list of what goes along, the table of the pages, the selectors, the hash
 * Faked:  nothing; the states are made here
 * Proves: the password page is told a page of the app and the entries named for it, and nothing
 *         else, and gives entries back in the wallet, account and network of the lock alone
 */
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { RouteUrls } from '@shared/route-urls';
import { walletIdOf } from '@shared/storage/wallet-of-window';

import type { RootState } from '@app/store';

import {
  agentRequestParam,
  isOtherResultWaiting,
  pageAfterUnlock,
  pageFromUnlockState,
  requestParams,
  sendFormEntries,
  stateForUnlock,
} from './page-after-unlock';

const typed = {
  amount: '0.0123',
  recipient: 'the recipient',
  recipientBnsName: 'name.btc',
  memo: 'the memo',
  symbol: 'btc',
  assetId: 'the asset',
};
const stays = 'stays behind';
/** Whatever a page may have in its router state, all of it at once. */
const everything = {
  ...typed,
  fee: stays,
  feeType: stays,
  nonce: stays,
  tx: stays,
  unsignedTx: stays,
  psbt: stays,
  utxos: [{ txid: stays }],
  intent: { recipient: stays },
  message: stays,
  title: stays,
  error: { message: stays },
  inputsToSign: [{ index: stays }],
  btcTx: { txid: stays },
  from: { pathname: '/cat21-list' },
  isOutcomeUnknown: false,
  isSendingMax: true,
  prefilledCatNumber: 21,
  values: { ...typed, fee: stays, tx: stays, nested: { recipient: stays } },
  backgroundLocation: { pathname: '/activity', search: stays, state: { tx: stays } },
};
const search = `?requestId=7&${agentRequestParam}=8&other=${encodeURIComponent(stays)}`;
function handedOver(pathname: string, state: unknown = everything) {
  return pageAfterUnlock({ pathname, search, hash: `#${stays}`, state, key: 'abc' });
}

/** One address for each page the app names. */
const addresses = Object.values(RouteUrls).map(page =>
  (page.startsWith('/') ? page : `/${page}`)
    .replace(/\/\*$/u, '/an-asset')
    .replace('/:chain?', '/btc')
    .replaceAll(/:(\w+)/gu, 'the-$1')
);

const home = { pathname: '/' };
const isSendingMax = true;
const behind = { backgroundLocation: { pathname: '/activity' } };

describe('what the password page is told', () => {
  it.each([
    ['/send/btc', { pathname: '/send/btc', state: { ...typed, isSendingMax } }],
    ['/send/btc/recipient-accounts', { pathname: '/send/btc', state: { ...typed, isSendingMax } }],
    ['/send/stx', { pathname: '/send/stx', state: typed }],
    ['/send/sip10/an-asset', { pathname: '/send/sip10/an-asset', state: typed }],
    [
      '/send/btc/choose-fee',
      { pathname: '/send/btc/choose-fee', state: { values: typed, isSendingMax } },
    ],
    // A review comes back as the form it was made from.
    ['/send/btc/confirm', { pathname: '/send/btc', state: { ...typed, isSendingMax } }],
    ['/send/btc/disabled', { pathname: '/send/btc/disabled' }],
    ['/receive', { pathname: '/receive', state: behind }],
    ['/receive/btc', { pathname: '/receive/btc', state: behind }],
    ['/token/an-asset', { pathname: '/token/an-asset', state: behind }],
    ['/cat21-mint-confirm', { pathname: '/cat21-mint-confirm', search: '?cat21RequestId=8' }],
    ['/sign-psbt', { pathname: '/sign-psbt', search: '?requestId=7' }],
    ['/send-transfer/edit-fee', { pathname: '/send-transfer/edit-fee', search: '?requestId=7' }],
    ['/cat21-transfer', { pathname: '/cat21-transfer' }],
    ['/settings', { pathname: '/settings' }],
    ['/view-secret-key', { pathname: '/view-secret-key' }],
    ['/activity', { pathname: '/activity' }],
  ])('%s, with its own entries alone', (pathname, told) => {
    expect(handedOver(pathname)).toEqual(told);
  });

  it('the page of the fees with what its send was made for, which decides there', () => {
    const madeFor = { accountId: 'aabbccdd:0', networkId: 'mainnet' };
    const page = '/send/btc/choose-fee';
    const more = { ...madeFor, accountName: stays };
    expect(handedOver(page, { ...everything, madeFor: more })).toEqual({
      pathname: page,
      state: { values: typed, isSendingMax, madeFor },
    });
    for (const madeForOther of [
      'aabbccdd:0',
      { accountId: 'aabbccdd:0' },
      { ...madeFor, networkId: 1 },
    ]) {
      const told = handedOver(page, { ...everything, madeFor: madeForOther });
      expect(told.state).toEqual({ values: typed, isSendingMax });
    }
  });

  it.each([
    ['/cat21-mint-confirm', '/cat21-mint'],
    ['/cat21-transfer-confirm', '/cat21-transfer'],
    ['/cat21-create-ask-confirm', '/cat21-create-ask'],
    ['/cat21-buy-confirm', '/cat21-buy'],
    ['/cat21-accept-bid-confirm', '/'],
  ])('%s without a request of the agent is its form, which starts empty', (pathname, form) => {
    expect(pageAfterUnlock({ pathname, search: '?other=1', state: everything })).toEqual({
      pathname: form,
    });
  });

  it.each([
    '/unlock',
    '/get-started',
    '/back-up-secret-key',
    '/set-password',
    '/sign-in',
    '/forgot-password',
    '/increase-fee/btc',
    '/send/btc/error',
    '/request-error',
    '/send/stx/confirm',
    '/send/sip10/an-asset/confirm',
    '/sent/btc/the-txid',
    '/sent/stx/the-txid',
    '/sign-psbt/summary',
    '/send-transfer/summary',
    '/send/btc/connect-your-ledger',
    '/sign-psbt/awaiting-approval',
    '/send/stx/confirm/broadcast-error',
    '/no-such-page',
    'https://example.com/',
    '//example.com',
  ])('of %s nothing: the home page opens', pathname => {
    expect(handedOver(pathname)).toEqual(home);
  });

  it.each(['/send/btc/error', '/request-error'])(
    'of %s that a transaction may have been sent, and none of its words',
    pathname => {
      const of = 'ab'.repeat(32);
      expect(handedOver(pathname, { ...everything, isOutcomeUnknown: true, of })).toEqual({
        pathname,
        state: { isOutcomeUnknown: true, of },
      });
      // Without its hash, or with another text in its place, it matches no wallet.
      for (const other of [undefined, stays, of.toUpperCase(), { of }])
        expect(handedOver(pathname, { ...everything, isOutcomeUnknown: true, of: other })).toEqual({
          pathname,
          state: { isOutcomeUnknown: true, of: '' },
        });
      expect(handedOver(pathname, { ...everything, isOutcomeUnknown: 'true' })).toEqual(home);
    }
  );

  it.each(['/send/btc/error', '/sent/btc/the-txid', '/request-error', '/sign-psbt/summary'])(
    'of %s the result nobody has seen, and none of its words',
    pathname => {
      const of = 'ab'.repeat(32);
      const txid = 'cd'.repeat(32);
      for (const late of ['sent', 'failed']) {
        expect(handedOver(pathname, { ...everything, late, of, txid })).toEqual({
          pathname,
          state: { late, of, txid },
        });
        expect(handedOver(pathname, { ...everything, late, of, txid: stays })).toEqual({
          pathname,
          state: { late, of },
        });
      }
      expect(handedOver(pathname, { ...everything, isOutcomeUnknown: true, of, txid })).toEqual({
        pathname,
        state: { isOutcomeUnknown: true, of, txid },
      });
      expect(handedOver(pathname, { ...everything, late: stays, of, txid })).toEqual(home);
    }
  );

  it('of no page of the app anything that is not named', () => {
    expect(addresses.length).toBeGreaterThanOrEqual(79);
    const told = addresses.map(address => handedOver(address));
    expect(told.filter(page => JSON.stringify(page).includes(stays))).toEqual([]);
    expect(told.map(page => handedOver(page.pathname, page.state)).map(page => page.state)).toEqual(
      told.map(({ state }) => state)
    );
    const names = told.flatMap(({ state = {} }) => [
      ...Object.keys(state),
      ...Object.keys(state.values ?? {}),
      ...Object.keys(state.backgroundLocation ?? {}),
    ]);
    // Whoever adds one says here why the browser may keep it on the disk.
    expect([...new Set(names)].sort()).toEqual(
      [...sendFormEntries, 'backgroundLocation', 'isSendingMax', 'pathname', 'values'].sort()
    );
    expect(sendFormEntries).toEqual(Object.keys(typed));
  });

  it.each([
    { recipient: { address: 'nested' }, amount: ['1'] },
    { recipient: null, amount: true },
  ])('no entry that is not a text or a number: %j', entries => {
    expect(handedOver('/send/btc', entries).state).toEqual({ isSendingMax: false });
    expect(handedOver('/send/btc/choose-fee', { values: entries })).toEqual({
      pathname: '/send/btc',
      state: { isSendingMax: false },
    });
  });

  it('no page behind an overlay that the app does not have', () => {
    const state = { backgroundLocation: { pathname: '//example.com' } };
    expect(handedOver('/receive/btc', state)).toEqual({ pathname: '/receive/btc' });
  });

  it.each([null, undefined, 'a text', [], {}, { pathname: 7 }])(
    'the home page for %j',
    notAPage => {
      expect(pageAfterUnlock(notAPage)).toEqual(home);
    }
  );
});

describe('the address of a request', () => {
  const root = join(__dirname, '../..');
  function sources(folder: string): string[] {
    return readdirSync(join(root, folder), { recursive: true, encoding: 'utf8' })
      .filter(name => /\.tsx?$/u.test(name) && !name.includes('.spec.'))
      .map(name => readFileSync(join(root, folder, name), 'utf8'));
  }

  it('keeps every parameter a page reads', () => {
    const read = sources('app').flatMap(source =>
      [...source.matchAll(/initialSearchParams\s*\.get(?:All)?\('(\w+)'\)/gu)].map(
        ([, name]) => name
      )
    );
    expect(read.length).toBeGreaterThanOrEqual(24);
    expect([...new Set(read)].filter(name => !requestParams.includes(name))).toEqual([]);
  });

  it('keeps a parameter that is there several times, in order', () => {
    const several = '?recipient=a&amount=1&recipient=b&amount=2';
    expect(pageAfterUnlock({ pathname: '/send-transfer', search: several })).toEqual({
      pathname: '/send-transfer',
      search: several,
    });
  });
});

function stateOf({
  fingerprint = 'aabbccdd',
  accountIndex = 0,
  currentNetworkId = 'mainnet',
  salt = 'the salt',
  encryptedSecretKey = 'the encrypted key',
} = {}): RootState {
  const state: unknown = {
    active: { account: { fingerprint, accountIndex } },
    ui: { hasSwitched: false },
    networks: { ids: [], entities: {}, currentNetworkId },
    wallets: { ids: [fingerprint], entities: { [fingerprint]: { fingerprint } } },
    softwareKeys: {
      salt,
      ids: [fingerprint],
      entities: { [fingerprint]: { id: fingerprint, type: 'software', encryptedSecretKey } },
    },
  };
  function isState(value: unknown): value is RootState {
    return typeof value === 'object';
  }
  if (!isState(state)) throw new Error('no state');
  return state;
}

describe('entries come back', () => {
  const page = { pathname: '/send/btc', state: everything };
  const told = stateForUnlock(page, stateOf());

  it('in the same wallet, account and network', () => {
    expect(pageFromUnlockState(told, stateOf())).toEqual({
      pathname: '/send/btc',
      state: { ...typed, isSendingMax },
    });
  });

  it.each([
    ['another wallet', { fingerprint: '11223344' }],
    ['the same words stored anew', { salt: 'another salt', encryptedSecretKey: 'another key' }],
    ['another account', { accountIndex: 1 }],
    ['another network', { currentNetworkId: 'testnet4' }],
  ])('not in %s', (_, other) => {
    expect(pageFromUnlockState(told, stateOf(other))).toEqual(home);
    // A page without entries belongs to every wallet.
    const settings = stateForUnlock({ pathname: '/settings' }, stateOf());
    expect(pageFromUnlockState(settings, stateOf(other))).toEqual({ pathname: '/settings' });
  });

  it('not when nothing says where they are from', () => {
    expect(pageFromUnlockState({ from: told.from }, stateOf())).toEqual(home);
    expect(pageFromUnlockState({ from: told.from, of: undefined }, stateOf())).toEqual(home);
  });

  it('never with more than is named, whatever the history has', () => {
    const { of } = { of: undefined, ...told };
    expect(pageFromUnlockState({ from: page, of }, stateOf())).toEqual({
      pathname: '/send/btc',
      state: { ...typed, isSendingMax },
    });
  });

  it('by a hash over the name of the wallet, the account and the network, and nothing else', () => {
    const { of } = { of: undefined, ...told };
    const parts = [walletIdOf(stateOf()), 'aabbccdd', 0, 'mainnet'];
    expect(of).toBe(bytesToHex(sha256(utf8ToBytes(JSON.stringify(parts)))));
    expect(Object.keys(told).sort()).toEqual(['from', 'of']);
    const text = JSON.stringify(told);
    for (const part of [walletIdOf(stateOf()), 'the salt', 'the encrypted key', 'aabbccdd'])
      expect(text).not.toContain(part);
  });

  it('told apart where the parts read the same in a row', () => {
    const names = [
      { fingerprint: 'aa', accountIndex: 11, currentNetworkId: 'mainnet' },
      { fingerprint: 'aa1', accountIndex: 1, currentNetworkId: 'mainnet' },
    ].map(parts => ({ of: undefined, ...stateForUnlock(page, stateOf(parts)) }).of);
    expect(names[0]).toHaveLength(64);
    expect(names[1]).toHaveLength(64);
    expect(names[0]).not.toBe(names[1]);
  });
});

describe('a result that waits behind the password page', () => {
  const txid = 'ab'.repeat(32);
  const otherTxid = 'cd'.repeat(32);
  const of = 'ef'.repeat(32);
  const unknown = { isOutcomeUnknown: true, of, txid };
  function behind(state: object) {
    return { idx: 3, usr: { from: { pathname: RouteUrls.SendBtcError, state } } };
  }

  it.each([
    ['is there', behind(unknown), otherTxid, true],
    ['is there for a send without a txid', behind(unknown), undefined, true],
    ['is there on its way to the password page', { usr: unknown }, otherTxid, true],
    ['is there when it was not sent', behind({ late: 'failed', of }), txid, true],
    ['is the one of the same transaction', behind(unknown), txid, false],
    ['is not there behind a form', behind(typed), txid, false],
    ['is not there behind a page alone', { usr: { from: { pathname: '/' } } }, txid, false],
    ['is not there without a state', { usr: null }, txid, false],
    ['is not there without an entry', null, txid, false],
  ])('%s', (_, entry, asked, isWaiting) => {
    expect(isOtherResultWaiting(entry, asked)).toBe(isWaiting);
  });
});
