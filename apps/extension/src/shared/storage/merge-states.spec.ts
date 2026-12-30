import { describe, expect, it } from 'vitest';

import { mergeStates } from './merge-states';

const layout = { _persist: { version: 3, rehydrated: true } };

function merged(known: object, own: object, stored: object, storedLayout = layout) {
  const states = {
    known: { ...known, ...layout },
    own: { ...own, ...layout },
    stored: { ...stored, ...storedLayout },
  };
  return mergeStates(states, ['wallets', 'softwareKeys', 'keychains']);
}

describe('the state a window stores', () => {
  it.each([
    [
      'a changed field, beside another one changed elsewhere',
      { a: 1, b: 1 },
      { a: 2, b: 1 },
      { a: 1, b: 3 },
      { a: 2, b: 3 },
    ],
    ['a field changed in both: the one of the window', { a: 1 }, { a: 2 }, { a: 3 }, { a: 2 }],
    ['an added field', {}, { a: 1 }, { b: 2 }, { a: 1, b: 2 }],
    ['no field this window removed', { a: 1, b: 1 }, { b: 1 }, { a: 1, b: 2 }, { b: 2 }],
    ['no field another one removed', { a: 1, b: 1 }, { a: 1, b: 2 }, { b: 1 }, { b: 2 }],
    ['a list as one value', { a: [1] }, { a: [1, 2] }, { a: [1, 3] }, { a: [1, 2] }],
    ['a list this window did not change', { a: [1] }, { a: [1] }, { a: [1, 3] }, { a: [1, 3] }],
    ['a value in place of none', { a: null }, { a: { b: 1 } }, { a: null }, { a: { b: 1 } }],
  ])('has %s', (_, known, own, stored, expected) => {
    expect(merged({ slice: known }, { slice: own }, { slice: stored })).toEqual({
      slice: expected,
      ...layout,
    });
  });

  it('has the wallet, its key and its keychains from one state', () => {
    const known = { wallets: 'w', softwareKeys: { id: 'k', salt: 's' }, keychains: 'c' };
    const other = { wallets: 'w2', softwareKeys: { id: 'k2', salt: 's2' }, keychains: 'c2' };
    const own = { ...known, softwareKeys: { id: 'k3', salt: 's' } };
    expect(merged(known, own, other)).toEqual({ ...own, ...layout });
    expect(merged(known, known, other)).toEqual({ ...other, ...layout });
  });

  describe('of a list with its entries', () => {
    const [x, y, z] = ['x', 'y', 'z'].map(id => ({ id, name: `network ${id}`, url: 'here' }));
    function networks(...entries: { id: string }[]) {
      return {
        ids: entries.map(({ id }) => id),
        entities: Object.fromEntries(entries.map(entry => [entry.id, entry])),
        currentNetworkId: 'mainnet',
      };
    }
    it.each([
      ['removed elsewhere, one added here', [x], [x, y], [], [y]],
      ['removed here, one added elsewhere', [x], [], [x, y], [y]],
      ['added in both', [x], [x, z], [x, y], [x, y, z]],
      ['the same one added in both', [], [x], [x], [x]],
      [
        'changed here, removed elsewhere',
        [x],
        [{ ...x, url: 'there' }],
        [],
        [{ ...x, url: 'there' }],
      ],
      [
        'the same one changed in both, each another field',
        [x],
        [{ ...x, url: 'there' }],
        [{ ...x, name: 'mine' }],
        [{ ...x, url: 'there', name: 'mine' }],
      ],
      [
        'the same field of one changed in both',
        [x],
        [{ ...x, url: 'there' }],
        [{ ...x, url: 'elsewhere' }],
        [{ ...x, url: 'there' }],
      ],
    ])('names exactly the entries there are: %s', (_, known, own, stored, expected) => {
      const states = [known, own, stored].map(entries => ({ networks: networks(...entries) }));
      expect(merged(states[0], states[1], states[2])).toEqual({
        networks: networks(...expected),
        ...layout,
      });
    });
  });

  it('has the wallet and the index of the active account from one state', () => {
    function active(fingerprint: string, accountIndex: number) {
      return { active: { account: { fingerprint, accountIndex } } };
    }
    const states = [active('aabbccdd', 0), active('aabbccdd', 2), active('b2c3d4e5', 1)] as const;
    expect(merged(...states)).toEqual({ ...states[1], ...layout });
    expect(merged(states[0], states[0], states[2])).toEqual({ ...states[2], ...layout });
  });

  it('is its own as a whole when the other window corrected the fingerprint', () => {
    function state(fingerprint: string, last: number) {
      return {
        softwareKeys: { ids: [fingerprint], entities: { [fingerprint]: 'key' }, salt: 'salt' },
        wallets: { ids: [fingerprint], entities: { [fingerprint]: 'wallet' } },
        chains: { stx: { [fingerprint]: { highestAccountIndex: last } } },
        active: { account: { fingerprint, accountIndex: last } },
      };
    }
    const own = state('00000000', 1);
    expect(merged(state('00000000', 0), own, state('a1b2c3d4', 0))).toEqual({ ...own, ...layout });
  });

  it('has never fewer accounts than are stored', () => {
    function accounts(highestAccountIndex: number) {
      return { chains: { stx: { aabbccdd: { highestAccountIndex } } } };
    }
    expect(merged(accounts(0), accounts(1), accounts(2))).toMatchObject(accounts(2));
    expect(merged(accounts(2), accounts(1), accounts(2))).toMatchObject(accounts(2));
    expect(merged(accounts(0), accounts(3), accounts(2))).toMatchObject(accounts(3));
  });

  it('is its own as a whole over a state of another layout', () => {
    const older = { _persist: { version: 2, rehydrated: true } };
    expect(merged({ a: 1 }, { a: 1 }, { a: 2, b: 3 }, older)).toEqual({ a: 1, ...layout });
  });
});
