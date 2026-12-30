import { isDeepEqual, uniqueBy } from 'remeda';

/**
 * What a window stores when another one of the same wallet may have stored since. Each window
 * holds the whole state, so what it did not change itself can be older than what is stored.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fieldOf(value: unknown, name: string): unknown {
  return isRecord(value) && Object.hasOwn(value, name) ? value[name] : undefined;
}

interface States {
  /**
   * What the storage can have of this window: its state as of the last write that succeeded, or
   * as it took it over, and as of each write that failed since. One that failed may have landed.
   */
  known: readonly unknown[];
  /** The state of this window now. */
  own: unknown;
  /** What is stored now. */
  stored: unknown;
}

function fieldsOf({ known, own, stored }: States, name: string): States {
  return {
    known: known.map(state => fieldOf(state, name)),
    own: fieldOf(own, name),
    stored: fieldOf(stored, name),
  };
}

function hasChanged({ known, own }: States) {
  return known.some(state => !isDeepEqual(state, own));
}

function changedOrStored(states: States) {
  return hasChanged(states) ? states.own : states.stored;
}

/** How many accounts a wallet has. A window that makes one can know of fewer than are stored. */
const NEVER_SMALLER = 'highestAccountIndex';

interface EntityState extends Record<string, unknown> {
  ids: unknown[];
  entities: Record<string, unknown>;
}

function isEntityState(value: unknown): value is EntityState {
  return isRecord(value) && Array.isArray(value.ids) && isRecord(value.entities);
}

/**
 * A list with its entries: `ids` always names exactly the entries there are, in the order that
 * is stored, with those only this window has after them.
 */
function mergeEntities(states: States, own: EntityState, stored: EntityState) {
  const entities = mergeEach(fieldsOf(states, 'entities'), mergeField);
  const ids = uniqueBy([...stored.ids, ...own.ids], String);
  return {
    ...mergeEach(states, mergeField),
    ids: ids.filter(id => Object.hasOwn(entities, String(id))),
    entities,
  };
}

function mergeField(states: States, name: string): unknown {
  const { own, stored } = states;
  if (isEntityState(own) && isEntityState(stored)) return mergeEntities(states, own, stored);
  if (isRecord(own) && isRecord(stored)) {
    return mergeEach(states, mergeField);
  }
  const merged = changedOrStored(states);
  if (name === NEVER_SMALLER && typeof merged === 'number' && typeof stored === 'number') {
    return Math.max(merged, stored);
  }
  return merged;
}

/** A field without a value is left out, as the browser stores it. */
function mergeEach(states: States, merge: (fields: States, name: string) => unknown) {
  const names = [states.stored, states.own].flatMap(state =>
    isRecord(state) ? Object.keys(state) : []
  );
  return Object.fromEntries(
    [...new Set(names)]
      .map((name): [string, unknown] => [name, merge(fieldsOf(states, name), name)])
      .filter(([, value]) => value !== undefined)
  );
}

/** What the storage can have (`known`) once the write of this state failed, each state once. */
export function withFailed(known: readonly unknown[], state: unknown): readonly unknown[] {
  return known.some(each => isDeepEqual(each, state)) ? known : [...known, state];
}

function layoutOf(state: unknown) {
  return fieldOf(fieldOf(state, '_persist'), 'version');
}

/** The fingerprints of the Secret Keys, by which the wallets, the accounts and the active one go. */
function fingerprintsOf(state: unknown) {
  return fieldOf(fieldOf(state, 'softwareKeys'), 'ids');
}

/**
 * The state to store: field by field what this window changed, and for the rest what is
 * stored. A list counts as one value. The slices of `whole` belong together and come from one
 * state: from this window once it changed one of them. The active account is one value too: its
 * wallet and its index. A state of another layout is not merged, nor one where the fingerprint
 * of the Secret Key is another: one of the two windows has corrected it, and their accounts are
 * under different names. This window stores its own state as a whole then. A slice that is not
 * stored at all comes from this window.
 */
export function mergeStates(
  states: States,
  { whole, isActiveChosen }: { whole: readonly string[]; isActiveChosen: boolean }
): unknown {
  const { own, stored } = states;
  if (!isRecord(stored) || layoutOf(stored) !== layoutOf(own)) return own;
  if (!isDeepEqual(fingerprintsOf(stored), fingerprintsOf(own))) return own;
  const isWholeOwn = whole.some(name => hasChanged(fieldsOf(states, name)));
  return mergeEach(states, (fields, name) => {
    if (name === '_persist') return fields.own;
    if (fields.stored === undefined) return fields.own;
    if (whole.includes(name)) return isWholeOwn ? fields.own : fields.stored;
    if (name === 'active') return isActiveChosen ? fields.own : changedOrStored(fields);
    return mergeField(fields, name);
  });
}
