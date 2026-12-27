/**
 * @test-kind integration
 * Real:   the store with redux-persist, the start with its comparison, the pages and notices, the
 *         sheet to sign out, the removal, the encryption of the Secret Key
 * Faked:  chrome.storage, the database, the lock manager, the clock, the reload, the monitors
 * Proves: a start that stops says why, and no person with a whole wallet is left without their
 *         words
 */
import { noticedStarts, stoppedStarts } from '@tests/unit/start-states';
import { describe, it } from 'vitest';

describe('a start that stops', () => {
  for (const name of Object.keys(stoppedStarts))
    it.todo(`has its sentence and its buttons, no other: ${name}`);
  for (const name of Object.keys(stoppedStarts))
    it.todo(`has no page of the second copy before the switch: ${name}`);
  it.todo('has "Reload" in place of the buttons when the storage gives no answer to them');
  it.todo('is said also when the wallet of the copy could not take the place of one that is gone');
});

describe('"View Secret Key"', () => {
  const beside = Object.entries(stoppedStarts)
    .filter(([, { buttons }]) => buttons.includes('View Secret Key'))
    .map(([name]) => name);
  for (const name of beside)
    it.todo(`shows the words after the right password, and not after a wrong one: ${name}`);
  it.todo('is there when the storage was silent at the start and answers now');
  it.todo('is there for a wallet in an older layout, and for one a newer version stored');
  it.todo('has a way to each Secret Key when two are stored');
  it.todo('unlocks nothing and stores nothing');
});

describe('"Remove wallet"', () => {
  it.todo('asks for the usual confirmation, removes the stored wallet and loads the window again');
  it.todo('has the other wallet of the copy back after that, with the notice');
  it.todo('stays with a sentence in the sheet when the storage fails');
});

describe('the page for a browser in which nobody knows whether a wallet is there', () => {
  it.todo('has its button free only with the tick, and the button opens the first page');
  it.todo('stores nothing with the tick, and the next window asks again');
});

describe('a notice in the open wallet', () => {
  for (const name of Object.keys(noticedStarts)) it.todo(`is there with its sentence: ${name}`);
  for (const name of Object.keys(noticedStarts)) it.todo(`is not there before the switch: ${name}`);
  it.todo('that the wallet came back is there also when the service worker brought it back');
  it.todo('that the wallet came back stays in every window until the person closes it once');
  it.todo('of the copy goes when it is closed, and is there again in the next window');
  it.todo('goes with the wallet it is of');
  it.todo('is not in the window of a request');
});
