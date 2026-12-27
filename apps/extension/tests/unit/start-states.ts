/**
 * What lies in the browser before a window starts, for every start that shows a page or a notice
 * of the second copy, with the sentence a person reads. Data alone, so that the specs in jsdom and
 * the pictures of the real extension begin with the very same states.
 */

/** The sentences as they are released, word for word. */
export const startSentences = {
  A: 'The stored wallet does not match our records, so we stopped. Nothing was changed. Make sure you have your Secret Key, then ask for help on our issues page. Never send anyone your Secret Key.',
  B: 'Your wallet could not be read. We did not delete it. Close the browser completely and open it again. If this message stays, restore your wallet with your Secret Key.',
  C: 'The safety copy of your wallet could not be read. Make sure you have your Secret Key written down.',
  D: "The wallet's storage could not be read, so we stopped. Nothing was changed. Close the browser completely and open it again. If you had a wallet here, keep your Secret Key ready.",
  E: 'Your wallet was restored from its safety copy. Agent mode is off. Check your settings and your agent spending limits. If an account is missing, add it again: it comes back with the same address.',
  noWalletTick: 'I have no wallet here, or I have its Secret Key.',
  /** Not of the second copy: the page of today for whatever could not be read. */
  unreadable:
    'The wallet could not read what is stored in this browser, so it stopped and deleted nothing. Reload to try again. If this message stays, close the browser completely and open it again. Do not remove the extension: that would delete a wallet stored here.',
  damaged:
    "The wallet stored in this browser is damaged and can't be opened. Nothing was deleted. You can sign out to remove it from this browser. You can only get it back with its own Secret Key, the words you wrote down. This window can't show them, so sign out only if you have them.",
};

type Stored = 'wallet' | 'ledger' | 'damaged' | 'none';

interface StartState {
  stored: Stored;
  notes: 'none' | 'names the stored wallet gone' | 'unreadable';
  /** Whose copy there is. `silent`: the database fails, whatever it holds. */
  copy: 'none' | 'own' | 'another' | 'silent';
  sentence: keyof typeof startSentences;
  buttons: string[];
}

/** For each reason to stop (`StopReason`) but the storage that is silent, which holds no state. */
export const stoppedStarts: Record<string, StartState> = {
  'two-wallets': {
    stored: 'wallet',
    notes: 'none',
    copy: 'another',
    sentence: 'A',
    buttons: ['View Secret Key', 'Remove wallet'],
  },
  'two-wallets, one on a Ledger': {
    stored: 'ledger',
    notes: 'none',
    copy: 'another',
    sentence: 'A',
    buttons: ['Remove wallet'],
  },
  gone: {
    stored: 'wallet',
    notes: 'names the stored wallet gone',
    copy: 'none',
    sentence: 'A',
    buttons: ['View Secret Key', 'Remove wallet'],
  },
  'gone-copy-not-known': {
    stored: 'wallet',
    notes: 'names the stored wallet gone',
    copy: 'silent',
    sentence: 'B',
    buttons: ['View Secret Key', 'Remove wallet'],
  },
  'damaged-copy-not-known': {
    stored: 'damaged',
    notes: 'none',
    copy: 'silent',
    sentence: 'B',
    buttons: ['Sign out'],
  },
  damaged: {
    stored: 'damaged',
    notes: 'none',
    copy: 'none',
    sentence: 'damaged',
    buttons: ['Reload', 'Sign out'],
  },
  'copy-not-known': {
    stored: 'none',
    notes: 'none',
    copy: 'silent',
    sentence: 'D',
    buttons: ['Create or restore a wallet'],
  },
  unreadable: {
    stored: 'wallet',
    notes: 'unreadable',
    copy: 'own',
    sentence: 'unreadable',
    buttons: ['Reload', 'View Secret Key', 'Remove wallet'],
  },
};

/** For each start that opens the wallet and says something beside it. */
export const noticedStarts: Record<string, Omit<StartState, 'buttons'>> = {
  'the copy gives no answer': { stored: 'wallet', notes: 'none', copy: 'silent', sentence: 'C' },
  'the wallet came back': { stored: 'none', notes: 'none', copy: 'another', sentence: 'E' },
};
