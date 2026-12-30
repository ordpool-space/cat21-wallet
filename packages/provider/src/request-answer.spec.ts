// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';

import { initInpageProvider } from './index';

/**
 * The wallet gives an answer again when it cannot know that the site has it, so
 * a site can get two messages for one request.
 */
interface Dispatched {
  id: string;
}

function isProvider(value: unknown): value is { request(method: string): Promise<unknown> } {
  return typeof value === 'object' && value !== null && 'request' in value;
}

function message(data: unknown) {
  window.dispatchEvent(new MessageEvent('message', { data }));
}

const requests: Dispatched[] = [];
initInpageProvider({
  onDispatch: request => requests.push(request),
  env: { platform: 'extension', branch: 'test', commitSha: 'test', version: '0.0.0' },
});
function ask() {
  const provider: unknown = Reflect.get(window, 'Cat21Provider');
  if (!isProvider(provider)) throw new Error('The provider is missing');
  const answer = provider.request('sendTransfer');
  const settled = vi.fn();
  answer.then(settled, settled);
  const { id } = requests[requests.length - 1];
  return { id, settled };
}

const sent = { jsonrpc: '2.0', result: { txid: 'ab' } };
const failed = { jsonrpc: '2.0', error: { code: 4002, message: 'Not sent' } };

it.each([
  ['the same answer', sent, sent],
  ['an error after a result', sent, failed],
  ['a result after an error', failed, sent],
])('a request takes its first answer only: %s', async (_, first, second) => {
  const parsed = vi.spyOn(window, 'removeEventListener');
  const one = ask();
  const other = ask();
  message({ ...first, id: one.id });
  message({ ...second, id: one.id });
  await Promise.resolve();
  expect(one.settled.mock.calls).toEqual([[{ ...first, id: one.id }]]);
  // Nothing listens for the first request any more, and the second message ends no other.
  expect(parsed).toHaveBeenCalledTimes(1);
  expect(other.settled).not.toHaveBeenCalled();
  message({ ...sent, id: other.id });
  await Promise.resolve();
  expect(other.settled).toHaveBeenCalledTimes(1);
  parsed.mockRestore();
});
