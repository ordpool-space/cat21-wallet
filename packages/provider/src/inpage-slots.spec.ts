// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { initInpageProvider } from './index';

/**
 * Who owns `window.LeatherProvider` and the WBIP004 list when the CAT-21 wallet
 * and real Leather are both installed. Both inject their inpage script from a
 * content script at document_start, and Chrome sets no order between two
 * extensions, so both orders are run.
 *
 * Leather's side is its own slot logic, as leather-io/mono `dev` 1a0fd0ea7
 * (2026-10-21) writes it: `packages/provider/src/init-inpage-provider.ts:116`
 * defines `LeatherProvider` with no `configurable` and catches a failure with a
 * warning; `packages/provider/src/add-leather-to-providers.ts:25` pushes its
 * WBIP004 entry unconditionally.
 */
const leatherProvider = { isLeather: true, getProductInfo: () => ({ name: 'Leather' }) };
const leatherStacksProvider = { isLeatherStacks: true };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The page's WBIP004 list, created as Leather and this wallet both create it. */
function btcProviders(win: Window): unknown[] {
  const list: unknown = Reflect.get(win, 'btc_providers');
  if (Array.isArray(list)) return list;
  const created: unknown[] = [];
  Reflect.set(win, 'btc_providers', created);
  return created;
}

/** Leather's own slots: `LeatherProvider` (:116), `StacksProvider` (:94), `HiroWalletProvider` (:105). */
function leatherInpage(win: Window) {
  btcProviders(win).push({ id: 'LeatherProvider', name: 'Leather' });
  for (const [slot, value] of [
    ['StacksProvider', leatherStacksProvider],
    ['HiroWalletProvider', leatherStacksProvider],
    ['LeatherProvider', leatherProvider],
  ] as const) {
    try {
      Object.defineProperty(win, slot, {
        get: () => value,
        // eslint-disable-next-line @typescript-eslint/no-empty-function
        set() {},
      });
    } catch {
      // Leather swallows the failure with a console message.
    }
  }
}

function ourInpage() {
  initInpageProvider({
    onDispatch: () => undefined,
    env: { platform: 'extension', branch: 'test', commitSha: 'test', version: '0.0.0' },
  });
}

/**
 * sats-connect's lookup of a WBIP004 id: sats-connect 4.2.1 pins
 * `@sats-connect/core` 0.10.0, whose `getProviderById` is
 * `id.split('.').reduce((acc, part) => acc?.[part], window)`.
 */
function getProviderById(win: Window, id: string): unknown {
  return id.split('.').reduce<unknown>((acc, part) => {
    if (typeof acc !== 'object' || acc === null) return undefined;
    return Reflect.get(acc, part);
  }, win);
}

/** A fresh window: a slot defined without `configurable` cannot be removed again. */
function freshWindow(): Window {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  if (win === null) throw new Error('iframe has no window');
  vi.stubGlobal('window', win);
  return win;
}

/** A provider's `getProductInfo().name`, or undefined. */
function productName(provider: unknown): string | undefined {
  if (!isRecord(provider) || typeof provider.getProductInfo !== 'function') return undefined;
  const info: unknown = provider.getProductInfo();
  return isRecord(info) && typeof info.name === 'string' ? info.name : undefined;
}

function entriesWithId(win: Window, id: string): number {
  return btcProviders(win).filter(p => isRecord(p) && p.id === id).length;
}

function slots(win: Window) {
  const stacks: unknown = Reflect.get(win, 'StacksProvider');
  const hiro: unknown = Reflect.get(win, 'HiroWalletProvider');
  return {
    leatherName: productName(Reflect.get(win, 'LeatherProvider')),
    cat21Name: productName(Reflect.get(win, 'Cat21Provider')),
    leatherEntries: entriesWithId(win, 'LeatherProvider'),
    cat21Entries: entriesWithId(win, 'Cat21Provider'),
    viaSatsConnect: getProviderById(win, 'LeatherProvider'),
    stacksIsLeathers: stacks === leatherStacksProvider,
    hiroIsLeathers: hiro === leatherStacksProvider,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('window.LeatherProvider and btc_providers with real Leather installed', () => {
  it('Leather owns its slot and its entry when Leather injects first', () => {
    const win = freshWindow();
    leatherInpage(win);
    // The slot is taken, so this wallet does not try to define it (a try on
    // Leather's non-configurable slot would throw and warn).
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    ourInpage();
    expect(warn).not.toHaveBeenCalledWith('Unable to set LeatherProvider');
    warn.mockRestore();
    expect(slots(win)).toEqual({
      leatherName: 'Leather',
      cat21Name: 'CAT-21 wallet',
      leatherEntries: 1,
      cat21Entries: 1,
      viaSatsConnect: leatherProvider,
      stacksIsLeathers: true,
      hiroIsLeathers: true,
    });
  });

  it('Leather owns its slot and its entry when the CAT-21 wallet injects first', () => {
    const win = freshWindow();
    ourInpage();
    leatherInpage(win);
    // Leather's descriptor names no `configurable`, so the slot keeps the
    // `configurable: true` ours set: Leather owns it, but unlocked.
    expect(Object.getOwnPropertyDescriptor(win, 'LeatherProvider')?.configurable).toBe(true);
    expect(slots(win)).toEqual({
      leatherName: 'Leather',
      cat21Name: 'CAT-21 wallet',
      leatherEntries: 1,
      cat21Entries: 1,
      viaSatsConnect: leatherProvider,
      stacksIsLeathers: true,
      hiroIsLeathers: true,
    });
  });
});

describe('window.LeatherProvider without Leather', () => {
  it('lands a Leather-only page on the CAT-21 wallet, with no Leather entry in the list', () => {
    const win = freshWindow();
    ourInpage();
    expect(Reflect.get(win, 'LeatherProvider')).toBe(Reflect.get(win, 'Cat21Provider'));
    expect(slots(win)).toMatchObject({
      leatherName: 'CAT-21 wallet',
      leatherEntries: 0,
      cat21Entries: 1,
    });
  });
});
