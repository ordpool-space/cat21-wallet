import { expect, it } from 'vitest';

import {
  SEND_REFUSALS,
  type SendRefusal,
  SendRefusedError,
  signatureNotGiven,
  signingFailure,
} from './send-refusals';

const dropped: Record<SendRefusal, string> = {
  'coin-already-spent':
    'This coin is used by a transaction that is still waiting for a block, so the website got no signature. Try again once it is confirmed.',
  'coin-maybe-spent':
    'This coin may already be used by an earlier transaction, so the website got no signature. Try again in about 10 minutes.',
  'coin-free-soon':
    'This coin may already be used by an earlier transaction, so the website got no signature. Try again in about 2 minutes.',
  'spent-coins-unreadable':
    'The wallet could not check which coins are already spent, so the website got no signature. Try again in a moment.',
  locked:
    'The wallet was locked or reloaded after this was signed, so the website got no signature. Start the request again from the site.',
  'account-changed':
    'The wallet is on another account now, so the website got no signature. Start the request again from the site.',
  'wallet-changed': 'Your wallet was changed in another window, so the website got no signature.',
  'network-changed':
    'The wallet is on another network now, so the website got no signature. Start the request again from the site.',
  'storage-failed': 'The wallet could not read its own state, so the website got no signature.',
  'network-unknown': 'The wallet does not know this network, so the website got no signature.',
  'transaction-unreadable': 'The transaction could not be read, so the website got no signature.',
  'replaced-confirmed':
    'The earlier transaction is already in a block and can no longer be replaced, so the website got no signature.',
  'limits-changed':
    'The limits for agents were changed or turned off after this was signed, or could not be read, so the website got no signature.',
};

it.each(SEND_REFUSALS)('a dropped signature is told as one: %s', reason => {
  expect(signatureNotGiven(new SendRefusedError(reason))).toBe(dropped[reason]);
});

it('before a signature nothing was signed, and any other cause keeps its words', () => {
  expect(signingFailure(new SendRefusedError('storage-failed'))).toBe(
    'The wallet could not read its own state, so nothing was signed.'
  );
  for (const told of [signingFailure, signatureNotGiven]) {
    expect(told(new Error('The signer says why'))).toBe('The signer says why');
    expect(told('no error')).toBe('');
  }
});
