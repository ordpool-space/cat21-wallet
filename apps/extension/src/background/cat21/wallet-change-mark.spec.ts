import { describe, expect, it } from 'vitest';

import {
  AGENT_LIMITS_KEY,
  AGENT_LIMITS_MOVED_KEY,
  AGENT_MODE_OFF_KEY,
  agentModeOffKey,
} from '@shared/storage/agent-limits-keys';
import { UNLOCK_ID_KEY } from '@shared/storage/unlocked-key';

import { createWalletChangeMark } from './wallet-change-mark';

type OnChanged = (changes: Record<string, unknown>, areaName: string) => void;

describe('createWalletChangeMark', () => {
  it.each([
    ['the stored wallet changes', { 'persist:root': {} }, 'local', true],
    ['the wallet is locked or unlocked', { [UNLOCK_ID_KEY]: {} }, 'session', true],
    ['limits are saved', { [AGENT_LIMITS_KEY]: {} }, 'local', true],
    ['the limits begin anew', { [AGENT_LIMITS_MOVED_KEY]: {} }, 'local', true],
    ['agent mode is turned off', { [agentModeOffKey('e87a850b:0')]: {} }, 'local', true],
    ['agent mode is held off', { [AGENT_MODE_OFF_KEY]: {} }, 'session', true],
    ['something else in the session changes', { 'cat21:spent-coins': {} }, 'session', false],
    ['the day of spending changes', { 'cat21:spend-ledger': {} }, 'local', false],
    ['another area has the same key', { 'persist:root': {} }, 'session', false],
  ])('when %s', (_label, changes, areaName, isAnother) => {
    const listeners: OnChanged[] = [];
    const mark = createWalletChangeMark({
      onChanged: { addListener: listener => void listeners.push(listener) },
      limitsChanges: () => 0,
    });
    const before = mark();
    expect(mark()).toBe(before);
    for (const listener of listeners) listener(changes, areaName);
    expect(mark() !== before).toBe(isAnother);
  });

  it('when the limits change for this service worker alone', () => {
    let count = 0;
    const mark = createWalletChangeMark({
      onChanged: { addListener: () => undefined },
      limitsChanges: () => count,
    });
    const before = mark();
    count = 1;
    expect(mark()).not.toBe(before);
  });
});
