/**
 * @test-kind unit
 * Real:   compare-stored-wallet.ts
 * Faked:  nothing
 * Proves: what follows from the stored wallet and its copy, for every combination
 */
import { describe, expect, it } from 'vitest';

import { compareAtStart, compareBeforeEmptying, listOf } from './compare-stored-wallet';
import type { WalletNotes } from './wallet-notes';

type Places = Parameters<typeof compareAtStart>[0];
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
function piecesOf(id: string) {
  return [`the salt of ${id}`, `the key of ${id}`];
}
function stored(id: string, notes: Partial<WalletNotes> = {}): Stored {
  return { is: 'wallet', id, pieces: piecesOf(id), isNewer: false, notes: noted(notes) };
}
function newer(id: string, notes: Partial<WalletNotes> = {}): Stored {
  return { is: 'wallet', id, pieces: piecesOf(id), isNewer: true, notes: noted(notes) };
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
  return { is: 'unreadable', id, pieces: [], listed: [], canComeBack: false };
}
/** These can be recognised in it, beside the wallet it names or without one. */
function piecesIn(id: string | null, ...pieces: string[]): Copy {
  return { is: 'unreadable', id, pieces, listed: [], canComeBack: false };
}
/** Its wallet and its list can be read, and the key of C is beside them. */
function besideC(id: string | null, ...listed: string[]): Copy {
  return {
    is: 'unreadable',
    id,
    pieces: ['the key of C'],
    listed,
    canComeBack: id !== null,
  };
}
/** The same once it could not be put aside. */
function notKept(id: string, ...listed: string[]): Copy {
  return { is: 'unreadable', id, pieces: ['the key of C'], listed, canComeBack: false };
}
const [saltOfA, keyOfA] = piecesOf('A');
/** One alone is enough, also beside one of the wallet that goes. */
const piecesOfC = [
  piecesIn(null, 'the salt of C'),
  piecesIn(null, 'the key of C'),
  piecesIn(null, saltOfA, 'the key of C'),
  piecesIn('A', 'the key of C'),
];
/** These are never touched. */
const outOfReach: Copy[] = [{ is: 'silent' }, { is: 'newer' }];
/** Nobody knows what is in them. */
const notKnown: Copy[] = [
  ...outOfReach,
  ...piecesOfC,
  unreadable(),
  unreadable('A'),
  unreadable('B'),
];
const everyCopy: Copy[] = [copyOf('A'), copyOf('B', 'A'), noCopy(), noCopy('A'), ...notKnown];
const besideUnknown = { isBesideUnknownCopy: true };

function beside(place: Stored, copies: Copy[]): Places[] {
  return copies.map(copy => ({ stored: place, copy }));
}

interface Case {
  says: string;
  /** Examples; each of them has the same answer. */
  places: Places[];
  answer: ReturnType<typeof compareAtStart>;
}

/** The wallets are A and B. Together the cases have every answer there is. */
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
      ...beside(stored('A', { begun: 'A' }), [
        unreadable(),
        unreadable('A'),
        piecesIn(null, saltOfA, keyOfA),
      ]),
      ...beside(stored('A', { begun: 'A', gone: ['B'] }), [unreadable('B')]),
    ],
    answer: { do: 'finish-removal', copy: 'emptied', then: 'no-wallet' },
  },
  {
    says: 'a removal had begun: finishes it, and leaves a copy out of reach or of another wallet',
    places: beside(stored('A', { begun: 'A' }), [
      ...outOfReach,
      ...piecesOfC,
      unreadable('B'),
      besideC('A'),
      besideC('B', 'B'),
      notKept('B'),
    ]),
    answer: { do: 'finish-removal', copy: 'stays', then: 'no-wallet' },
  },
  {
    says: 'a removal had begun: finishes it, and another wallet in the copy comes back',
    places: beside(stored('A', { begun: 'A' }), [copyOf('B'), copyOf('B', 'A'), besideC('B')]),
    answer: { do: 'finish-removal', copy: 'stays', then: 'bring-back' },
  },
  {
    says: 'the stored wallet is gone: the one in the copy that no note names comes back',
    places: [
      ...beside(stored('A', { gone: ['A'] }), [copyOf('B'), besideC('B')]),
      ...beside(stored('A'), [copyOf('B', 'A'), besideC('B', 'A')]),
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
      ...beside(newer('A', { gone: ['A'] }), [...notKnown, besideC('B')]),
      // The list of the copy counts, also when what is beside it could not be put aside.
      ...beside(stored('A'), [besideC(null, 'A'), besideC('A', 'A'), notKept('B', 'A')]),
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
    places: beside(stored('A'), [
      ...piecesOfC,
      unreadable(),
      unreadable('A'),
      unreadable('B'),
      besideC('A', 'B'),
      besideC('B'),
    ]),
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
      ...piecesOfC,
      unreadable('B'),
    ]),
    answer: { do: 'finish-removal', copy: 'stays', then: 'no-wallet' },
  },
  {
    says: 'none is stored, and a removal had begun: finishes it, and another wallet comes back',
    places: beside(noneStored({ begun: 'A' }), [copyOf('B'), copyOf('B', 'A'), besideC('B')]),
    answer: { do: 'finish-removal', copy: 'stays', then: 'bring-back' },
  },
  {
    says: 'none is stored: the one in the copy that no note names comes back, also "on purpose"',
    places: [
      ...beside(noneStored(), [copyOf('A'), copyOf('A', 'B'), besideC('A', 'B')]),
      ...beside(noneStored({ gone: ['B'], isEmptyOnPurpose: true }), [copyOf('A'), besideC('A')]),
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
      ...piecesOfC,
      unreadable('B'),
      besideC(null),
      besideC('A'),
      notKept('B'),
    ]),
    answer: { do: 'no-wallet', copy: 'stays' },
  },
  {
    says: 'none is stored, nothing says why, and nobody knows the copy: stops',
    places: beside(noneStored({ gone: ['A'] }), [...notKnown, besideC('A'), notKept('B')]),
    answer: { do: 'stop', because: 'copy-not-known' },
  },
  {
    says: 'the stored one is damaged: the one in the copy comes back, the damaged one is kept',
    places: beside(damaged({ gone: ['B'] }), [copyOf('A'), copyOf('A', 'B'), besideC('A')]),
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
    places: beside(damaged(), [...notKnown, besideC(null), besideC('A', 'A'), notKept('B')]),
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
  answer: ReturnType<typeof compareBeforeEmptying>;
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
    copies: [unreadable(), unreadable('A'), unreadable('B'), piecesIn(null, saltOfA, keyOfA)],
    answer: 'take-unreadable',
  },
  {
    says: 'leaves one that is out of reach, or unreadable with what may be another wallet in it',
    copies: [...outOfReach, ...piecesOfC, unreadable('C'), besideC('A'), besideC('C')],
    answer: 'leave',
  },
  { says: 'has nothing to take', copies: [noCopy(), noCopy('A')], answer: 'nothing-there' },
];

type Verdict = ReturnType<typeof compareAtStart>;

function union(...lists: (readonly string[])[]) {
  return [...new Set(lists.flat())].sort();
}
const lists = [[], ['A'], ['B'], ['A', 'B']];
const everyStored: Stored[] = [
  { is: 'silent' },
  { is: 'unreadable' },
  ...[null, 'A', 'B'].flatMap(begun =>
    lists.flatMap((gone): Stored[] => [
      stored('A', { begun, gone }),
      stored('A', { begun, gone, ...besideUnknown }),
      newer('A', { begun, gone }),
      noneStored({ begun, gone }),
      noneStored({ begun, gone, isEmptyOnPurpose: true }),
      damaged({ begun, gone }),
      ledger({ begun, gone }),
      ledger({ begun, gone, ...besideUnknown }),
      { is: 'ledger', isNewer: true, notes: noted({ begun, gone }) },
    ])
  ),
];
const everyPlaceOfACopy: Copy[] = [
  ...notKnown,
  ...lists.flatMap(gone => [noCopy(...gone), copyOf('A', ...gone), copyOf('B', ...gone)]),
  ...lists.flatMap(gone => [null, 'A', 'B'].map(id => besideC(id, ...gone))),
  ...lists.flatMap(gone => ['A', 'B'].map(id => notKept(id, ...gone))),
];

/** What lies in both places, and what was put aside. */
interface Stage extends Places {
  aside: (Stored | Copy)[];
}

/** Does what the answer says, on plain values. */
function carryOut(stage: Stage, verdict: Verdict): Stage {
  const { stored: place, copy, aside } = stage;
  if (verdict.do === 'stop' || verdict.do === 'open-as-it-is' || !('notes' in place)) return stage;
  const isFinished = verdict.do === 'finish-removal';
  const isBack = verdict.do === 'bring-back' || (isFinished && verdict.then === 'bring-back');
  const { begun } = place.notes;
  const gone = union(place.notes.gone, listOf(copy), isFinished && begun !== null ? [begun] : []);
  const isAside = 'putAside' in verdict && verdict.putAside;
  const kept = isAside ? [...aside, isBack ? place : copy] : aside;

  if (isBack) {
    if (copy.is === 'unreadable') {
      if (!copy.canComeBack || copy.id === null) throw new Error('Nothing to bring back');
      const { id } = copy;
      const all = [...kept, copy];
      return { stored: stored(id, { gone }), copy: copyOf(id, ...gone), aside: all };
    }
    if (copy.is !== 'wallet') throw new Error('Nothing to bring back');
    return { stored: stored(copy.id, { gone }), copy: copyOf(copy.id, ...gone), aside: kept };
  }
  const change = 'copy' in verdict ? verdict.copy : 'stays';
  function nextCopy(): Copy {
    if (change === 'emptied') return noCopy(...gone);
    if (change === 'stays') return 'gone' in copy ? { ...copy, gone } : copy;
    if (place.is !== 'wallet') throw new Error('Nothing to copy');
    return copyOf(place.id, ...gone);
  }
  const next = nextCopy();
  if (isFinished) {
    return { stored: noneStored({ gone, isEmptyOnPurpose: true }), copy: next, aside: kept };
  }
  const isOwnThere = place.is === 'wallet' && next.is === 'wallet' && next.id === place.id;
  const isSettled = isOwnThere || (place.is === 'ledger' && next.is === 'none');
  const isBesideUnknownCopy = place.notes.isBesideUnknownCopy && !isSettled;
  const notes = { ...place.notes, gone, begun: null, isBesideUnknownCopy };
  return { stored: { ...place, notes }, copy: next, aside: kept };
}

const every = everyStored.flatMap(place =>
  everyPlaceOfACopy.map(copy => {
    const before: Stage = { stored: place, copy, aside: [] };
    const verdict = compareAtStart(before);
    return { before, verdict, after: carryOut(before, verdict) };
  })
);
type Combination = (typeof every)[number];

function notesOf(place: Stored) {
  return 'notes' in place ? place.notes : noNotes;
}
function goneIn({ stored: place, copy }: Places) {
  return union(notesOf(place).gone, listOf(copy));
}
function idsIn(...places: (Stored | Copy)[]) {
  return places.flatMap(place => ('id' in place && place.id !== null ? [place.id] : []));
}
/** That a note says of it that it goes. */
function isNamed(id: string, { stored: place, copy }: Places) {
  return goneIn({ stored: place, copy }).includes(id) || notesOf(place).begun === id;
}
function hasOpened({ verdict }: Combination) {
  if (verdict.do === 'finish-removal') return verdict.then === 'bring-back';
  return ['open', 'open-as-it-is', 'bring-back'].includes(verdict.do);
}
/** Those a rule is broken for. It has to be about some, or it says nothing. */
function brokenBy(rule: {
  isAbout(one: Combination): boolean;
  isKept(one: Combination): boolean;
}): Combination[] {
  const about = every.filter(one => rule.isAbout(one));
  expect(about.length).toBeGreaterThan(0);
  return about.filter(one => !rule.isKept(one));
}

describe('what the stored wallet and its copy say together', () => {
  // Every place, every note and both lists are combined, and the answer is carried out. The
  // rules are read from what is stored afterwards.
  describe('over every combination', () => {
    it('has only answers the cases below have, and each of them', () => {
      function answers(verdicts: Verdict[]) {
        return union(verdicts.map(verdict => JSON.stringify(Object.entries(verdict).sort())));
      }
      expect(answers(every.map(({ verdict }) => verdict))).toEqual(
        answers(cases.map(({ answer }) => answer))
      );
    });

    it('still holds each wallet that no note names', () => {
      const broken = brokenBy({
        isAbout: ({ before }) => idsIn(before.stored, before.copy).some(id => !isNamed(id, before)),
        isKept: ({ before, after }) => {
          const held = idsIn(after.stored, after.copy, ...after.aside);
          return idsIn(before.stored, before.copy).every(
            id => isNamed(id, before) || held.includes(id)
          );
        },
      });
      expect(broken).toEqual([]);
    });

    it('still holds the wallet whose removal is noted beside another stored one', () => {
      const broken = brokenBy({
        isAbout: ({ before }) =>
          before.stored.is !== 'none' &&
          before.copy.is === 'wallet' &&
          before.copy.id === notesOf(before.stored).begun &&
          !idsIn(before.stored).includes(before.copy.id) &&
          !goneIn(before).includes(before.copy.id),
        isKept: ({ before, after }) =>
          idsIn(before.copy).every(id => idsIn(after.copy, ...after.aside).includes(id)),
      });
      expect(broken).toEqual([]);
    });

    it('has deleted a stored wallet only for the note of its own removal, or one that is gone', () => {
      const broken = brokenBy({
        isAbout: ({ before, after }) =>
          before.stored.is === 'wallet' && idsIn(after.stored).join() !== before.stored.id,
        isKept: ({ before }) => idsIn(before.stored).every(id => isNamed(id, before)),
      });
      expect(broken).toEqual([]);
    });

    it('has lost no Ledger', () => {
      const broken = brokenBy({
        isAbout: ({ before }) => before.stored.is === 'ledger',
        isKept: ({ after }) => after.stored.is === 'ledger',
      });
      expect(broken).toEqual([]);
    });

    it('has opened and brought back none that a note names in a place that could be read', () => {
      const broken = brokenBy({
        isAbout: one => hasOpened(one) && one.after.stored.is === 'wallet',
        isKept: ({ before, after }) => idsIn(after.stored).every(id => !isNamed(id, before)),
      });
      expect(broken).toEqual([]);
    });

    it('still holds what nobody could read, in its place or put aside, but for a removal', () => {
      const broken = brokenBy({
        isAbout: ({ before, verdict }) =>
          verdict.do !== 'finish-removal' &&
          !notesOf(before.stored).isEmptyOnPurpose &&
          (before.stored.is === 'damaged' || before.copy.is === 'unreadable'),
        isKept: ({ before, after }) => {
          const held = [after.stored, after.copy, ...after.aside];
          return [before.stored, before.copy]
            .filter(({ is }) => is === 'damaged' || is === 'unreadable')
            .every(({ is }) => held.some(place => place.is === is));
        },
      });
      expect(broken).toEqual([]);
    });

    it('still holds what may be of another wallet, also after a removal', () => {
      const broken = brokenBy({
        isAbout: ({ before: { copy } }) => copy.is === 'unreadable' && copy.pieces.length > 0,
        isKept: ({ before: { copy }, after }) => [after.copy, ...after.aside].includes(copy),
      });
      expect(broken).toEqual([]);
    });

    it('has the wallet a copy holds beside something else, once none that may open is stored', () => {
      const broken = brokenBy({
        isAbout: ({ before }) => {
          const { stored: place, copy } = before;
          if (copy.is !== 'unreadable' || !copy.canComeBack) return false;
          if (idsIn(copy).some(id => isNamed(id, before))) return false;
          return place.is === 'none' || place.is === 'damaged';
        },
        isKept: ({ before, after }) => idsIn(after.stored).join() === idsIn(before.copy).join(),
      });
      expect(broken).toEqual([]);
    });

    it('has touched no copy that was silent or of a newer version', () => {
      const broken = brokenBy({
        isAbout: ({ before }) => before.copy.is === 'silent' || before.copy.is === 'newer',
        isKept: ({ before, after }) => before.copy.is === after.copy.is,
      });
      expect(broken).toEqual([]);
    });

    it('writes nothing beside a state of a newer version it opens', () => {
      const broken = brokenBy({
        isAbout: one =>
          'isNewer' in one.before.stored && one.before.stored.isNewer && hasOpened(one),
        isKept: ({ verdict }) =>
          verdict.do === 'open-as-it-is' ||
          (verdict.do === 'finish-removal' && verdict.then === 'bring-back'),
      });
      expect(broken).toEqual([]);
    });

    it('locks out no wallet that was made beside a copy nobody could read', () => {
      const broken = brokenBy({
        isAbout: ({ before }) =>
          notesOf(before.stored).isBesideUnknownCopy &&
          idsIn(before.stored).every(id => !isNamed(id, before)),
        isKept: hasOpened,
      });
      expect(broken).toEqual([]);
    });

    it('stops at none that is stored on purpose, or while a removal is to be finished', () => {
      const broken = brokenBy({
        isAbout: ({ before }) =>
          before.stored.is === 'none' &&
          (before.stored.notes.isEmptyOnPurpose || before.stored.notes.begun !== null),
        isKept: ({ verdict }) => verdict.do !== 'stop',
      });
      expect(broken).toEqual([]);
    });

    it('lets nobody make a wallet while the copy may hold one, unless none is there on purpose', () => {
      const broken = brokenBy({
        isAbout: ({ before, verdict }) =>
          verdict.do === 'no-wallet' && !notesOf(before.stored).isEmptyOnPurpose,
        isKept: ({ before }) => 'gone' in before.copy,
      });
      expect(broken).toEqual([]);
    });

    it('finishes every removal of the stored wallet, and one whose wallet is deleted already', () => {
      const broken = brokenBy({
        isAbout: ({ before }) => {
          const { begun } = notesOf(before.stored);
          if (begun === null) return false;
          return before.stored.is === 'none' || idsIn(before.stored).includes(begun);
        },
        isKept: ({ verdict }) => verdict.do === 'finish-removal',
      });
      expect(broken).toEqual([]);
    });

    it('says the same at a second start, and still opens', () => {
      const broken = brokenBy({
        isAbout: hasOpened,
        isKept: ({ after }) => compareAtStart(after).do.startsWith('open'),
      });
      expect(broken).toEqual([]);
      const settled = every.map(({ after }) => carryOut(after, compareAtStart(after)));
      expect(settled).toEqual(every.map(({ after }) => after));
    });
  });

  it.each(cases)('$says', ({ places, answer }) => {
    expect(places.map(compareAtStart)).toEqual(places.map(() => answer));
  });
});

describe('directly before the copy is emptied', () => {
  it.each(emptyingCases)('$says', ({ copies, answer }) => {
    const own = { id: 'A', pieces: piecesOf('A') };
    const answers = copies.map(copy => compareBeforeEmptying(copy, own, noted({ gone: ['B'] })));
    expect(answers).toEqual(copies.map(() => answer));
  });
});
