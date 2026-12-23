import { MemoryRouter } from 'react-router';

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { defaultNetworksKeyedById } from '@leather.io/models';

import { useAddNetwork } from './use-add-network';

/** The form that enters a network, up to the first server it asks. */

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), addNetwork: vi.fn(), removeNetwork: vi.fn() }));
vi.mock('@stacks/common', () => ({ createFetchFn: () => mocks.fetch }));
vi.mock('@app/store/networks/networks.hooks', () => ({
  useNetworksActions: () => ({ addNetwork: mocks.addNetwork, removeNetwork: mocks.removeNetwork }),
}));

async function submit(key: string, bitcoinUrl = 'http://localhost:4010') {
  const { result } = renderHook(() => useAddNetwork(), { wrapper: MemoryRouter });
  await act(() =>
    result.current.onSubmit({
      key,
      name: 'My node',
      stacksUrl: 'http://localhost:3999',
      bitcoinUrl,
      bitcoinNetwork: 'regtest',
    })
  );
  return result.current.error;
}

beforeEach(() => {
  mocks.addNetwork.mockReset();
  mocks.removeNetwork.mockReset();
  mocks.fetch
    .mockReset()
    .mockImplementation((url: string) =>
      Promise.resolve(
        Response.json(url.endsWith('/mempool/recent') ? [] : { network_id: 2147483648 })
      )
    );
});

describe('the server of an entered network', () => {
  it('is refused outside the list, and no server is asked', async () => {
    expect(await submit('my-node', 'https://node.example.org/api')).toBe(
      "This server is not on the wallet's list, so the wallet does not use it. You can enter a server on this computer instead, at http://localhost or http://127.0.0.1."
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.removeNetwork).not.toHaveBeenCalled();
    expect(mocks.addNetwork).not.toHaveBeenCalled();
  });
});

describe('the key of an entered network', () => {
  it.each(Object.keys(defaultNetworksKeyedById))(
    'is refused when the wallet has it: %s',
    async id => {
      expect(await submit(id)).toBe('A network of the wallet has this key. Enter another one.');
      expect(mocks.fetch).not.toHaveBeenCalled();
      expect(mocks.removeNetwork).not.toHaveBeenCalled();
      expect(mocks.addNetwork).not.toHaveBeenCalled();
    }
  );

  it('is taken when it is a new one', async () => {
    expect(await submit('my-node')).toBe('');
    expect(mocks.addNetwork).toHaveBeenCalledWith(expect.objectContaining({ id: 'my-node' }));
  });
});
