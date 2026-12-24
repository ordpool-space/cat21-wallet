import { expect, it } from 'vitest';

import { whyNotSigned } from './nothing-signed';

const FALLBACK = 'The transaction could not be signed, so this try sent nothing.';

it.each([
  ['Your wallet was changed in another window, so nothing was signed.', 'wallet-changed'],
  [
    'The wallet could not read its own state, so nothing was signed. Try again.',
    'state-unreadable',
  ],
  ['The operation on device was rejected', 'device-refused'],
  ['User cancelled the signing operation', 'cancelled'],
])('keeps a known sentence: %s', (text, kind) => {
  expect(whyNotSigned(new Error(text))).toEqual({ text, kind });
});

it.each([
  [new TypeError('no key for bc1qw508d6 with 70000 sats'), 'TypeError'],
  [new Error('The operation on device was rejected: bc1qw508d6'), 'Error'],
  ['bc1qw508d6', 'string'],
])('says of any other cause only that this try sent nothing, and names its kind', (error, kind) => {
  expect(whyNotSigned(error)).toEqual({ text: FALLBACK, kind });
});
