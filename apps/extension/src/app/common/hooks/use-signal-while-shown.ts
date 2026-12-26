import { useEffect, useMemo } from 'react';

/**
 * Says whether the screen that asks still wants its answer: `signalNow()` is
 * aborted once the screen has gone, or once `owner` (the account it asks for)
 * is another one. What asked for the earlier owner keeps the aborted signal.
 */
export function useSignalWhileShown(owner: string): () => AbortSignal {
  const shown = useMemo(() => ({ owner, controller: new AbortController() }), [owner]);
  useEffect(() => {
    // An effect that runs again on a mounted screen starts afresh.
    if (shown.controller.signal.aborted) shown.controller = new AbortController();
    return () => shown.controller.abort();
  }, [shown]);
  return useMemo(() => () => shown.controller.signal, [shown]);
}
