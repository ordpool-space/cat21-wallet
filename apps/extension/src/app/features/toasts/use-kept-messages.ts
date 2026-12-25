import { useCallback, useState } from 'react';

import type { KeptMessage } from './use-toast';

/**
 * With another message. It joins every one it shares a transaction with: each
 * transaction takes the place of another in one line, and the line ends as a whole.
 */
function withMessage(kept: readonly KeptMessage[], { message, txids, sentFrom }: KeptMessage) {
  function isOfThisLine(other: KeptMessage) {
    return other.txids.some(txid => txids.includes(txid));
  }
  const line = kept.filter(isOfThisLine).flatMap(other => other.txids);
  return [
    ...kept.filter(other => !isOfThisLine(other)),
    { message, txids: [...new Set([...line, ...txids])], sentFrom },
  ];
}

/** The same list when none of them ends, so that a page only holds its button when it moves. */
function without(kept: readonly KeptMessage[], isOver: (message: KeptMessage) => boolean) {
  return kept.some(isOver) ? kept.filter(message => !isOver(message)) : kept;
}

/** HACK -- Cat21: the messages that stay until the person closes them. */
export function useKeptMessages() {
  const [kept, setKept] = useState<readonly KeptMessage[]>([]);

  const keep = useCallback((message: KeptMessage) => setKept(all => withMessage(all, message)), []);
  const endKept = useCallback(
    (txid: string) => setKept(all => without(all, ({ txids }) => txids.includes(txid))),
    []
  );
  const closeKept = useCallback(() => setKept(all => without(all, () => true)), []);
  const closeOthers = useCallback(
    () => setKept(all => without(all, ({ sentFrom }) => sentFrom === undefined)),
    []
  );
  return { kept, keep, endKept, closeKept, closeOthers };
}
