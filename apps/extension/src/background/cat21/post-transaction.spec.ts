import { afterEach, expect, it, vi } from 'vitest';

import { postTransaction } from './post-transaction';

afterEach(() => {
  vi.restoreAllMocks();
});

it('posts the hex as plain text and ends with the signal', async () => {
  const answer = new Response('ab'.repeat(32));
  const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(answer);
  const { signal } = new AbortController();
  expect(await postTransaction('https://api.example/api', '0200', signal)).toBe(answer);
  expect(fetched.mock.calls).toEqual([
    [
      'https://api.example/api/tx',
      { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '0200', signal },
    ],
  ]);
});
