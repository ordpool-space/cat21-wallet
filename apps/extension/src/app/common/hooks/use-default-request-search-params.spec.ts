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
    mocks.searchParams = new URLSearchParams(
      'origin=https://app.example.com&documentId=DOC-4F2A&tabId=7'
    );

    expect(useDefaultRequestParams()).toEqual({
      origin: 'https://app.example.com',
      flow: null,
      documentId: 'DOC-4F2A',
      tabId: 7,
    });
  });

  // The empty documentId is never sent: `sendMessageToOriginatingFrame` drops it, so a url
  // without the param answers no frame at all, never the top frame.
  test('a url without a documentId yields an empty documentId, never a frame number', () => {
    mocks.searchParams = new URLSearchParams('origin=https://app.example.com&frameId=0&tabId=7');

    expect(useDefaultRequestParams()).toEqual({
      origin: 'https://app.example.com',
      flow: null,
      documentId: '',
      tabId: 7,
    });
  });
});
