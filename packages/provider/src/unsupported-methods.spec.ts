// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { initInpageProvider } from './index';

/** The methods of the provider this slot of the page holds, for the calls a site makes. */
function providerIn(slot: string): Record<string, unknown> {
  const provider: unknown = Reflect.get(window, slot);
  if (typeof provider !== 'object' || provider === null) throw new Error(`no ${slot}`);
  return { ...provider };
}

function call(slot: string, method: string): unknown {
  const ask = providerIn(slot)[method];
  if (typeof ask !== 'function') throw new Error(`${slot} has no ${method}`);
  return ask('request-token');
}

const methods = [
  'psbtRequest',
  'authenticationRequest',
  'transactionRequest',
  'signatureRequest',
  'structuredDataSignatureRequest',
];

describe('a method this wallet does not support', () => {
  initInpageProvider({
    onDispatch: () => undefined,
    env: { platform: 'extension', branch: 'test', commitSha: 'test', version: '0.0.0' },
  });

  afterEach(() => vi.restoreAllMocks());

  it.each(
    ['Cat21Provider', 'LeatherProvider', 'StacksProvider', 'HiroWalletProvider'].flatMap(slot =>
      methods.map(method => [slot, method] as const)
    )
  )('%s.%s() rejects, names request(), and asks nobody', async (slot, method) => {
    const dispatched = vi.spyOn(document, 'dispatchEvent');
    const posted = vi.spyOn(window, 'postMessage');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // A rejected promise, not an error thrown by the call itself.
    const answer = call(slot, method);
    expect(answer).toBeInstanceOf(Promise);
    await expect(answer).rejects.toThrow(
      /^This method is not supported\. Use request\(\) instead\.$/u
    );

    expect(dispatched).not.toHaveBeenCalled();
    expect(posted).not.toHaveBeenCalled();
    expect(warned).not.toHaveBeenCalled();
  });
});
