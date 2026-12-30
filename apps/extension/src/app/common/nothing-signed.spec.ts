import { expect, it } from 'vitest';

import { SendRefusedError } from '@shared/cat21/send-refusals';

import { stoppedSentenceIn, whyNotSigned } from './nothing-signed';

const FALLBACK = 'The transaction could not be signed, so this try sent nothing.';

it.each([
  ['Your wallet was changed in another window, so nothing was signed.', 'wallet-changed'],
  [
    'The wallet could not read its own state, so nothing was signed. Try again.',
    'state-unreadable',
  ],
  ['The wallet was locked, so nothing was signed.', 'locked'],
  ['The operation on device was rejected', 'device-refused'],
  ['User cancelled the signing operation', 'cancelled'],
])('keeps a known sentence: %s', (text, kind) => {
  expect(whyNotSigned(new Error(text))).toEqual({ text, kind });
});

it.each([
  ['wallet-changed', 'Your wallet was changed in another window, so nothing was sent.'],
  ['storage-failed', 'The wallet could not read its own state, so nothing was sent.'],
] as const)('says of a signature that was dropped that nothing was sent: %s', (reason, text) => {
  expect(whyNotSigned(new SendRefusedError(reason))).toEqual({ text, kind: reason });
});

it.each([
  [new TypeError('no key for bc1qw508d6 with 70000 sats'), 'TypeError'],
  [new Error('The operation on device was rejected: bc1qw508d6'), 'Error'],
  ['bc1qw508d6', 'string'],
])('says of any other cause only that this try sent nothing, and names its kind', (error, kind) => {
  expect(whyNotSigned(error)).toEqual({ text: FALLBACK, kind });
});

it('says that a lock stopped the signature only of an action without one', () => {
  const text = 'locked: The wallet was locked, so nothing was signed.';
  expect(stoppedSentenceIn(text, { isSigned: false })).toBe(
    'The wallet was locked, so nothing was signed.'
  );
  expect(stoppedSentenceIn(text, { isSigned: true })).toBeNull();
});
