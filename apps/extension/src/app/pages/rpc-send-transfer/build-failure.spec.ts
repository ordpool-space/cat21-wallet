import { AxiosError } from 'axios';
import { expect, it } from 'vitest';

import { BitcoinError } from '@leather.io/bitcoin';

import { buildFailureOf } from './build-failure';

it('promises another try only for a cause that passes', () => {
  expect(buildFailureOf(new AxiosError('Network Error'))).toEqual({
    isPassing: true,
    text: 'The fee could not be worked out just now, because a server did not answer. This window tries again by itself, so you can leave it open.',
  });
});

it.each([
  [
    new BitcoinError('InvalidAddress'),
    'This request names an address bitcoin cannot be sent to, so it cannot be approved. Cancel it, and start it again from the site with another address.',
  ],
  [
    new Error('No inputs to sign'),
    'The transaction of this request could not be built (No inputs to sign), so it cannot be approved. Cancel it, and change the request on the site.',
  ],
])('names a lasting cause and what the person can do: %s', (error, text) => {
  expect(buildFailureOf(error)).toEqual({ isPassing: false, text });
});
