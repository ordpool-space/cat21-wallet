// @vitest-environment jsdom
/**
 * @test-kind component
 * Real:   the row of an address with its copy sign and its tooltip, the copying up to the call of
 *         the browser
 * Faked:  `execCommand` of the browser
 * Proves: the row says "Copied!" only when the browser copied the address
 */
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { PsbtAddressTotalItem } from './psbt-address-total-item';

const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

const copy = vi.fn<(text: string | undefined) => boolean>();
beforeEach(() => {
  copy.mockReset();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    }
  );
  // jsdom has none.
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: () => copy(document.querySelector('textarea')?.value),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['says that the address was copied', true, 'Copied!'],
  ['does not claim a copy the browser did not make', false, address],
])('the row of an address %s', async (_, isCopied, told) => {
  copy.mockReturnValue(isCopied);
  render(
    <RadixTooltip.Provider delayDuration={0}>
      <PsbtAddressTotalItem hoverLabel={address} subtitle="bc1q…f3t4" value="10 000 sats" />
    </RadixTooltip.Provider>
  );
  const trigger = document.querySelector('[data-state]');
  const sign = trigger?.querySelector('svg');
  if (!trigger || !sign) throw new Error('The row has no copy sign');
  fireEvent.click(sign);
  expect(copy.mock.calls).toEqual([[address]]);
  // The click closes the tooltip, and the next look at the sign opens it.
  fireEvent.focus(trigger);
  expect((await screen.findByRole('tooltip')).textContent).toBe(told);
});
