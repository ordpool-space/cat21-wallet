import { describe, expect, it } from 'vitest';

import { UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';

import { createWalletChangeMark } from './wallet-change-mark';

type OnChanged = (changes: Record<string, unknown>, areaName: string) => void;

describe('createWalletChangeMark', () => {
  it.each([
    ['the stored wallet changes', { 'persist:root': {} }, 'local', true],
    ['the wallet is locked or unlocked', { [UNLOCK_ID_KEY]: {} }, 'session', true],
    ['something else in the session changes', { 'cat21:spent-coins': {} }, 'session', false],
    ['the day of spending changes', { 'cat21:spend-ledger': {} }, 'local', false],
    ['another area has the same key', { 'persist:root': {} }, 'session', false],
  ])('when %s', (_label, changes, areaName, isAnother) => {
    const listeners: OnChanged[] = [];
    const mark = createWalletChangeMark({
      onChanged: { addListener: listener => void listeners.push(listener) },
    });
    const before = mark();
    expect(mark()).toBe(before);
    for (const listener of listeners) listener(changes, areaName);
    expect(mark() !== before).toBe(isAnother);
  });
});
