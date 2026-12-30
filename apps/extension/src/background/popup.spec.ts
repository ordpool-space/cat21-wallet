import { afterEach, describe, expect, test, vi } from 'vitest';

import { popup } from './popup';

const url = '/popup.html#/request';

function stubWindows(windows: { current?: object; create(): Promise<unknown> }) {
  const create = vi.fn(windows.create);
  vi.stubGlobal('chrome', {
    windows: {
      getCurrent: (callback: (current?: object) => void) => callback(windows.current),
      create,
    },
  });
  return create;
}

describe(popup.name, () => {
  afterEach(() => vi.unstubAllGlobals());

  test('gives the window the browser opened', async () => {
    const create = stubWindows({
      current: { left: 100, top: 50, width: 1_000, height: 800 },
      create: () => Promise.resolve({ id: 31 }),
    });
    expect(await popup({ url })).toEqual({ id: 31 });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ url, type: 'popup' }));
  });

  test('rejects when the browser opens none', async () => {
    stubWindows({ current: {}, create: () => Promise.reject(new Error('No window')) });
    await expect(popup({ url })).rejects.toThrow('No window');
  });

  test('rejects when the browser names no current window', async () => {
    const create = stubWindows({ create: () => Promise.resolve({ id: 31 }) });
    await expect(popup({ url })).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });
});
