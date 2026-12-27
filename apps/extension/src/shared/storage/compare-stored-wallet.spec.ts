/**
 * @test-kind unit
 * Real:   compare-stored-wallet.ts
 * Faked:  nothing
 * Proves: what follows from the stored wallet and its copy, for every combination
 */
import { describe, it } from 'vitest';

import type { CompareAtStart, CompareBeforeEmptying, WalletNotes } from './compare-stored-wallet';

type Places = Parameters<CompareAtStart>[0];
type Stored = Places['stored'];
type Copy = Places['copy'];

const noNotes: WalletNotes = {
  begun: null,
  gone: [],
  isEmptyOnPurpose: false,
  isBesideUnknownCopy: false,
};
function noted(notes: Partial<WalletNotes>): WalletNotes {
  return { ...noNotes, ...notes };
}
function stored(id: string, notes: Partial<WalletNotes> = {}): Stored {
  return { is: 'wallet', id, isNewer: false, notes: noted(notes) };
}
function newer(id: string, notes: Partial<WalletNotes> = {}): Stored {
  return { is: 'wallet', id, isNewer: true, notes: noted(notes) };
}
function noneStored(notes: Partial<WalletNotes> = {}): Stored {
  return { is: 'none', notes: noted(notes) };
}
function damaged(notes: Partial<WalletNotes> = {}): Stored {
  return { is: 'damaged', notes: noted(notes) };
}
function ledger(notes: Partial<WalletNotes> = {}): Stored {
  return { is: 'ledger', isNewer: false, notes: noted(notes) };
}
function copyOf(id: string, ...gone: string[]): Copy {
  return { is: 'wallet', id, gone };
}
function noCopy(...gone: string[]): Copy {
  return { is: 'none', gone };
}
function unreadable(id: string | null = null): Copy {
  return { is: 'unreadable', id };
}
/** These are never touched. */
const outOfReach: Copy[] = [{ is: 'silent' }, { is: 'newer' }];
/** Nobody knows what is in them. */
const notKnown: Copy[] = [...outOfReach, unreadable(), unreadable('A'), unreadable('B')];
const everyCopy: Copy[] = [copyOf('A'), copyOf('B', 'A'), noCopy(), noCopy('A'), ...notKnown];
const besideUnknown = { isBesideUnknownCopy: true };

function beside(place: Stored, copies: Copy[]): Places[] {
  return copies.map(copy => ({ stored: place, copy }));
}

interface Case {
  says: string;
  /** Examples; each of them has the same answer. */
  places: Places[];
  answer: ReturnType<CompareAtStart>;
}

/** The wallets are A and B. Together the cases cover every combination, and each once. */
const cases: Case[] = [
  {
    says: 'a removal had begun: finishes it, and empties the copy of that wallet or of a gone one',
    places: [
      ...beside(stored('A', { begun: 'A' }), [copyOf('A'), copyOf('A', 'A'), copyOf('B', 'B')]),
      ...beside(stored('A', { begun: 'A', gone: ['B'] }), [copyOf('B')]),
    ],
    answer: { do: 'finish-removal', copy: 'emptied', then: 'no-wallet' },
  },
  {
    says: 'a removal had begun: finishes it, also when the copy is empty',
    places: beside(stored('A', { begun: 'A' }), [noCopy(), noCopy('A')]),
    answer: { do: 'finish-removal', copy: 'stays', then: 'no-wallet' },
  },
  {
    says: 'a removal had begun: finishes it, and deletes an unreadable copy without another wallet',
    places: [
      ...beside(stored('A', { begun: 'A' }), [unreadable(), unreadable('A')]),
      ...beside(stored('A', { begun: 'A', gone: ['B'] }), [unreadable('B')]),
    ],
    answer: { do: 'finish-removal', copy: 'emptied', then: 'no-wallet' },
  },
  {
    says: 'a removal had begun: finishes it, and leaves a copy out of reach or of another wallet',
    places: beside(stored('A', { begun: 'A' }), [...outOfReach, unreadable('B')]),
    answer: { do: 'finish-removal', copy: 'stays', then: 'no-wallet' },
  },
  {
    says: 'a removal had begun: finishes it, and another wallet in the copy comes back',
    places: beside(stored('A', { begun: 'A' }), [copyOf('B'), copyOf('B', 'A')]),
    answer: { do: 'finish-removal', copy: 'stays', then: 'bring-back' },
  },
  {
    says: 'the stored wallet is gone: the one in the copy that no note names comes back',
    places: [
      ...beside(stored('A', { gone: ['A'] }), [copyOf('B')]),
      ...beside(stored('A'), [copyOf('B', 'A')]),
    ],
    answer: { do: 'bring-back', putAside: false },
  },
  {
    says: 'the stored wallet is gone, and no other one is in reach: stops and deletes nothing',
    places: [
      ...beside(stored('A', { gone: ['A'] }), [copyOf('A'), noCopy(), copyOf('B', 'B')]),
      ...beside(stored('A', { ...besideUnknown, gone: ['A'] }), [copyOf('A'), noCopy()]),
      ...beside(stored('A'), [copyOf('A', 'A'), noCopy('A')]),
      ...beside(newer('A', { gone: ['A'] }), [copyOf('A'), copyOf('B'), noCopy()]),
    ],
    answer: { do: 'stop', because: 'gone' },
  },
  {
    says: 'the stored wallet is gone, and nobody knows the copy: stops, for a reason of its own',
    places: [
      ...beside(stored('A', { gone: ['A'] }), notKnown),
      ...beside(newer('A', { gone: ['A'] }), notKnown),
    ],
    answer: { do: 'stop', because: 'gone-copy-not-known' },
  },
  {
    says: 'both hold the same wallet: opens it',
    places: beside(stored('A', { gone: ['B'] }), [copyOf('A'), copyOf('A', 'B')]),
    answer: { do: 'open', copy: 'stays', putAside: false },
  },
  {
    says: 'the copy is empty, or holds a wallet that is gone: opens, and makes the copy',
    places: [
      ...beside(stored('A'), [noCopy(), noCopy('B'), copyOf('B', 'B')]),
      ...beside(stored('A', { gone: ['B'] }), [noCopy(), copyOf('B')]),
    ],
    answer: { do: 'open', copy: 'made', putAside: false },
  },
  {
    says: 'the copy is unreadable: opens, puts it aside, and makes a new one',
    places: beside(stored('A'), [unreadable(), unreadable('A'), unreadable('B')]),
    answer: { do: 'open', copy: 'made', putAside: true },
  },
  {
    says: 'the copy is silent or of a newer version: opens the stored wallet, and leaves the copy',
    places: [
      ...beside(stored('A'), outOfReach),
      ...beside(stored('A', { begun: 'B', gone: ['B'] }), outOfReach),
      ...beside(stored('A', besideUnknown), outOfReach),
    ],
    answer: { do: 'open', copy: 'stays', putAside: false },
  },
  {
    says: 'two different wallets, and the stored one was made beside a copy nobody could read: opens, puts the other one aside, and makes the copy',
    places: beside(stored('A', besideUnknown), [copyOf('B')]),
    answer: { do: 'open', copy: 'made', putAside: true },
  },
  {
    says: 'two different wallets, and neither is gone: stops',
    places: [
      ...beside(stored('A'), [copyOf('B')]),
      ...beside(stored('A', { begun: 'B' }), [copyOf('B')]),
    ],
    answer: { do: 'stop', because: 'two-wallets' },
  },
  {
    says: 'the state is of a newer version: opens it as it is, whatever the copy says',
    places: [
      ...beside(newer('A'), [copyOf('A'), copyOf('B'), noCopy(), ...notKnown]),
      ...beside({ is: 'ledger', isNewer: true, notes: noNotes }, everyCopy),
    ],
    answer: { do: 'open-as-it-is' },
  },
  {
    says: 'none is stored, and a removal had begun: finishes it, and what is left in the copy goes',
    places: [
      ...beside(noneStored({ begun: 'A' }), [copyOf('A'), copyOf('A', 'A'), copyOf('B', 'B')]),
      ...beside(noneStored({ begun: 'A' }), [unreadable(), unreadable('A')]),
    ],
    answer: { do: 'finish-removal', copy: 'emptied', then: 'no-wallet' },
  },
  {
    says: 'none is stored, and a removal had begun: finishes it, also when nobody knows the copy',
    places: beside(noneStored({ begun: 'A' }), [
      noCopy(),
      noCopy('A'),
      ...outOfReach,
      unreadable('B'),
    ]),
    answer: { do: 'finish-removal', copy: 'stays', then: 'no-wallet' },
  },
  {
    says: 'none is stored, and a removal had begun: finishes it, and another wallet comes back',
    places: beside(noneStored({ begun: 'A' }), [copyOf('B'), copyOf('B', 'A')]),
    answer: { do: 'finish-removal', copy: 'stays', then: 'bring-back' },
  },
  {
    says: 'none is stored: the one in the copy that no note names comes back, also "on purpose"',
    places: [
      ...beside(noneStored(), [copyOf('A'), copyOf('A', 'B')]),
      ...beside(noneStored({ gone: ['B'], isEmptyOnPurpose: true }), [copyOf('A')]),
    ],
    answer: { do: 'bring-back', putAside: false },
  },
  {
    says: 'none is stored, and the copy holds one that is gone: one can be made, the copy goes',
    places: [
      ...beside(noneStored({ gone: ['A'], isEmptyOnPurpose: true }), [copyOf('A')]),
      ...beside(noneStored(), [copyOf('A', 'A')]),
    ],
    answer: { do: 'no-wallet', copy: 'emptied' },
  },
  {
    says: 'none is stored, and none is in the copy: one can be made',
    places: [
      ...beside(noneStored(), [noCopy(), noCopy('A')]),
      ...beside(noneStored({ gone: ['A'], isEmptyOnPurpose: true }), [noCopy(), noCopy('A')]),
    ],
    answer: { do: 'no-wallet', copy: 'stays' },
  },
  {
    says: 'none is stored on purpose, and the copy is unreadable without another wallet: it goes',
    places: beside(noneStored({ gone: ['A'], isEmptyOnPurpose: true }), [
      unreadable(),
      unreadable('A'),
    ]),
    answer: { do: 'no-wallet', copy: 'emptied' },
  },
  {
    says: 'none is stored on purpose, and the copy is out of reach or of another wallet: it stays',
    places: beside(noneStored({ gone: ['A'], isEmptyOnPurpose: true }), [
      ...outOfReach,
      unreadable('B'),
    ]),
    answer: { do: 'no-wallet', copy: 'stays' },
  },
  {
    says: 'none is stored, nothing says why, and nobody knows the copy: stops',
    places: beside(noneStored({ gone: ['A'] }), notKnown),
    answer: { do: 'stop', because: 'copy-not-known' },
  },
  {
    says: 'the stored one is damaged: the one in the copy comes back, the damaged one is kept',
    places: beside(damaged({ gone: ['B'] }), [copyOf('A'), copyOf('A', 'B')]),
    answer: { do: 'bring-back', putAside: true },
  },
  {
    says: 'the stored one is damaged, and the copy holds none that may come back: stops',
    places: [
      ...beside(damaged({ gone: ['A'] }), [copyOf('A'), noCopy()]),
      ...beside(damaged({ begun: 'A' }), [copyOf('A'), noCopy('A')]),
      ...beside(damaged(), [copyOf('A', 'A'), noCopy()]),
    ],
    answer: { do: 'stop', because: 'damaged' },
  },
  {
    says: 'the stored one is damaged, and nobody knows the copy: stops',
    places: beside(damaged(), notKnown),
    answer: { do: 'stop', because: 'damaged-copy-not-known' },
  },
  {
    says: 'nobody can say which wallet the state holds, or the notes are unreadable: stops',
    places: beside({ is: 'unreadable' }, everyCopy),
    answer: { do: 'stop', because: 'unreadable' },
  },
  {
    says: 'the storage is silent: stops',
    places: beside({ is: 'silent' }, everyCopy),
    answer: { do: 'stop', because: 'silent' },
  },
  {
    says: 'a Ledger opens, whatever is noted, also when nobody knows the copy',
    places: beside(ledger({ gone: ['A'] }), [noCopy(), noCopy('A'), ...notKnown]),
    answer: { do: 'open', copy: 'stays', putAside: false },
  },
  {
    says: 'a Ledger opens beside a copy of a wallet that is gone, which goes',
    places: [
      ...beside(ledger({ gone: ['A'] }), [copyOf('A')]),
      ...beside(ledger(), [copyOf('A', 'A')]),
    ],
    answer: { do: 'open', copy: 'emptied', putAside: false },
  },
  {
    says: 'a Ledger that was connected beside a copy nobody could read: opens, and the wallet that turns up is put aside',
    places: beside(ledger(besideUnknown), [copyOf('A')]),
    answer: { do: 'open', copy: 'emptied', putAside: true },
  },
  {
    says: 'a Ledger beside a copy of a wallet that is not gone: stops',
    places: beside(ledger(), [copyOf('A')]),
    answer: { do: 'stop', because: 'two-wallets' },
  },
];

interface EmptyingCase {
  says: string;
  copies: Copy[];
  answer: ReturnType<CompareBeforeEmptying>;
}

/** A changes, and B is gone. */
const emptyingCases: EmptyingCase[] = [
  {
    says: 'takes the wallet that changes, and one that is gone',
    copies: [copyOf('A'), copyOf('B'), copyOf('C', 'C')],
    answer: 'take',
  },
  {
    says: 'leaves another wallet that no list names, also when the copy was silent at the start',
    copies: [copyOf('C'), copyOf('C', 'B')],
    answer: 'leave',
  },
  {
    says: 'takes an unreadable one, for a removal only, when no other wallet can be read in it',
    copies: [unreadable(), unreadable('A'), unreadable('B')],
    answer: 'take-unreadable',
  },
  {
    says: 'leaves one that is out of reach, or unreadable with another wallet in it',
    copies: [...outOfReach, unreadable('C')],
    answer: 'leave',
  },
  { says: 'has nothing to take', copies: [noCopy(), noCopy('A')], answer: 'nothing-there' },
];

describe('what the stored wallet and its copy say together', () => {
  // Every place, every note and both lists are combined, and the answer is carried out. The
  // rules are read from what is stored afterwards, not from the answer.
  describe('over every combination, by what is stored afterwards', () => {
    it.todo('has exactly one of the cases below for each');
    it.todo('still holds each wallet that no note names');
    it.todo('has deleted a wallet only for the note of its own removal, or one that is gone');
    it.todo('has opened and brought back none that a note names in a place that could be read');
    it.todo('still holds what nobody could read, in its place or put aside, but for a removal');
    it.todo('has touched no copy that was silent or of a newer version');
    it.todo('has changed nothing beside a state of a newer version it opened');
    it.todo('has locked out no wallet that was made beside a copy nobody could read');
    it.todo('has no note of an unknown copy beside the own copy');
    it.todo('is as it was after a stop');
    it.todo('has the name of a removal it finished on the list, and "on purpose" noted');
    it.todo('has no list that got shorter, and both lists in both places that could be read');
    it.todo('stays the same at a second start');
  });

  for (const { says } of cases) it.todo(says);
});

describe('directly before the copy is emptied', () => {
  for (const { says } of emptyingCases) it.todo(says);
});
