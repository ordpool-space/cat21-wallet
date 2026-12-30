import { expect, it, vi } from 'vitest';

import { runAndGoOn } from './run-and-go-on';

const logged = vi.hoisted(() => vi.fn());
vi.mock('@shared/logger', () => ({ logger: { error: logged } }));

class QuotaError extends Error {
  override name = 'QuotaError';
}

it.each([
  [
    'throws',
    () => {
      throw new QuotaError('the words of the text');
    },
    'QuotaError',
  ],
  ['rejects', () => Promise.reject(new QuotaError('the words of the text')), 'QuotaError'],
])('a step that %s ends, and only the kind of its error is logged', async (_, step, error) => {
  logged.mockClear();
  await expect(runAndGoOn('queries', step)).resolves.toBeUndefined();
  expect(logged.mock.calls).toEqual([
    ['A step after the change of the wallet failed', { step: 'queries', error }],
  ]);
});
