import type { Persistor } from 'redux-persist';

type State = Record<string, unknown>;
interface TabParts {
  name: string;
  /** What redux-persist writes the state with, before the store of the tab is loaded. */
  storage: { setItem(key: string, state: State): Promise<void> };
}
interface TabStore {
  store: { getState(): object; dispatch: unknown };
  persistor: Pick<Persistor, 'pause'>;
  /** The part of the state that redux-persist stores. */
  storedPartOf(state: object): State;
}

/** What one tab has begun, seen from outside: it takes no part in it and changes nothing. */
function tabAtWork({ name, storage }: TabParts, tooLate: string[]) {
  let own: TabStore | null = null;
  let isOver = false;
  let steps = 0;
  /** Each write of its state it asked for, in order, and how it ended. */
  const writes: ('open' | 'stored' | 'refused')[] = [];
  let written: State = {};
  const { setItem } = storage;
  function begins(what: string) {
    if (isOver) tooLate.push(`${name} ${what}`);
  }
  storage.setItem = async (key, state) => {
    begins('stores its state');
    written = { ...state };
    const nth = writes.push('open') - 1;
    try {
      await setItem(key, state);
      writes[nth] = 'stored';
    } catch (error) {
      writes[nth] = 'refused';
      throw error;
    }
  };
  function hasWrittenItsState() {
    if (own === null) return false;
    const state = own.storedPartOf(own.store.getState());
    return Object.keys({ ...state, ...written }).every(slice => state[slice] === written[slice]);
  }
  return {
    writes,
    follow(parts: TabStore) {
      own = parts;
      const { store } = parts;
      const { dispatch } = store;
      if (typeof dispatch !== 'function') throw new Error('The store has no dispatch');
      store.dispatch = (action: unknown) => {
        const answer: unknown = dispatch(action);
        if (typeof action !== 'function') return answer;
        begins('begins a step');
        steps += 1;
        function end() {
          steps -= 1;
        }
        void Promise.resolve(answer).then(end, end);
        return answer;
      };
    },
    /** What it has not finished. A step that waits for a derivation is one too. */
    left() {
      return [
        ...(steps > 0 ? [`${name}: a step`] : []),
        ...(writes.includes('open') ? [`${name}: a write`] : []),
        ...(hasWrittenItsState() ? [] : [`${name}: its state is not written`]),
      ];
    },
    /** As the browser ends a tab: whatever it still does from here on is too late. */
    end() {
      own?.persistor.pause();
      isOver = true;
    },
  };
}
type TabAtWork = ReturnType<typeof tabAtWork>;

/** The tabs of a spec, so that it waits for the end of what they do and not for a time. */
export function tabsAtWork() {
  let open: TabAtWork[] = [];
  /** What tabs did after they were ended. */
  const tooLate: string[] = [];
  return {
    tooLate,
    open(parts: TabParts) {
      const tab = tabAtWork(parts, tooLate);
      open.push(tab);
      return tab;
    },
    left: () => open.flatMap(tab => tab.left()),
    end() {
      open.forEach(tab => tab.end());
      open = [];
    },
  };
}
