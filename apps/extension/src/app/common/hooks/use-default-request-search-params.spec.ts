import { describe, expect, test, vi } from 'vitest';

import { useDefaultRequestParams } from './use-default-request-search-params';

const mocks = vi.hoisted(() => ({
  searchParams: new URLSearchParams(),
}));

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return { ...actual, useMemo: (factory: () => unknown) => factory() };
});

vi.mock('@app/common/initial-search-params', () => ({
  get initialSearchParams() {
    return mocks.searchParams;
  },
}));

describe(useDefaultRequestParams.name, () => {
  test('reads the requesting frame the background put in the popup url', () => {
    mocks.searchParams = new URLSearchParams('origin=https://app.example.com&frameId=42&tabId=7');

    expect(useDefaultRequestParams()).toEqual({
      origin: 'https://app.example.com',
      flow: null,
      frameId: 42,
      tabId: 7,
    });
  });

  test('a url without a frameId answers the top frame (0)', () => {
    mocks.searchParams = new URLSearchParams('origin=https://app.example.com&tabId=7');

    expect(useDefaultRequestParams()).toMatchObject({ frameId: 0, tabId: 7 });
  });
});
