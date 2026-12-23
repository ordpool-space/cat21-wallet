// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { NoServerError } from '@leather.io/models';

import { ServerRefusedError } from '@shared/server-guard';

import {
  Cat21AskPublishError,
  type Cat21OrderbookError,
} from '@app/common/cat21-orderbook/cat21-orderbook.types';

import { usePublishToOrderbook } from '../cat21-create-ask/use-publish-to-orderbook';
import { Cat21OrderbookPublishStatus } from './cat21-orderbook-publish-status';

/** What the sell form says after its ask went to the orderbook, or did not. */

const publishAsk = vi.hoisted(() => vi.fn());
vi.mock('@background/cat21/cat21-deps-io', () => ({ askPublisher: () => publishAsk }));
vi.mock('@leather.io/services', () => ({ getCat21OrdApiClient: () => ({}) }));
vi.mock('@app/common/cat21-orderbook/use-cat21-session-signer', () => ({
  useCat21SessionSigner: () => ({ ordinalsAddress: 'the-ordinals-address', signBip322: vi.fn() }),
}));
vi.mock('@app/store/networks/networks.selectors', () => ({
  useCurrentNetwork: () => ({ chain: { bitcoin: { mode: 'mainnet' } } }),
}));

function SellForm() {
  const { state, publish } = usePublishToOrderbook();
  if (state.step !== 'idle') return <Cat21OrderbookPublishStatus state={state} onClose={vi.fn()} />;
  const ask = {
    catId: 'ab'.repeat(32),
    askSats: 21_000,
    paymentAddress: 'the-payment-address',
    sellerUtxo: { txid: 'cd'.repeat(32), vout: 0 },
  };
  return <button onClick={() => publish(ask)}>Publish</button>;
}

async function shownAfter(error: Error) {
  publishAsk.mockRejectedValueOnce(error);
  const { container } = render(<SellForm />);
  fireEvent.click(screen.getByText('Publish'));
  await screen.findByTestId('orderbook-publish-error-close');
  return container.textContent;
}

afterEach(cleanup);

it.each<Cat21OrderbookError>([
  { code: 'network-error', detail: 'timeout of 10000ms exceeded' },
  { code: 'network-error', detail: 'Request aborted' },
  { code: 'rejected', detail: 'http-502' },
  { code: 'rejected', detail: 'http-408: Request Timeout' },
  { code: 'rejected', detail: 'http-500: Internal server error' },
])('says that the ask may be listed when it got no answer: $code $detail', async error => {
  expect(await shownAfter(new Cat21AskPublishError(error))).toBe(
    'Your ask may be listedYour ask may have reached the orderbook, but no answer came back. Check the orderbook before you try again.Close'
  );
});

it.each<[string, Error, string]>([
  [
    'the orderbook refused it',
    new Cat21AskPublishError({ code: 'not-current-owner' }),
    'This cat is no longer at your address, so it cannot be listed.',
  ],
  [
    'the orderbook refused it for another reason',
    new Cat21AskPublishError({ code: 'rejected', detail: 'catNumber must not be less than 0' }),
    'The orderbook rejected this ask.',
  ],
  [
    'the network has no orderbook',
    new Cat21AskPublishError({
      code: 'network-error',
      detail: new NoServerError('orderbook', 'signet').message,
    }),
    'Could not reach the orderbook. Check your connection and try again.',
  ],
  [
    'the wallet does not ask this server',
    new Cat21AskPublishError({
      code: 'network-error',
      detail: new ServerRefusedError('https://node.example.org/api/v1/asks').message,
    }),
    'Could not reach the orderbook. Check your connection and try again.',
  ],
  [
    'the cat could not be read before',
    new Error('Network Error'),
    'Could not reach the orderbook. Check your connection and try again.',
  ],
])('says that the cat is not listed when %s', async (_, error, sentence) => {
  expect(await shownAfter(error)).toBe(`Couldn't list this cat${sentence}Close`);
});
