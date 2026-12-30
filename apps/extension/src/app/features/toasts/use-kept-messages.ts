import { useCallback, useEffect, useState } from 'react';

import { readKeptMessages, storeKeptMessages } from './kept-messages-storage';
import type { KeptMessage } from './use-toast';

/**
 * With another message. It joins every one it shares a transaction with: each
 * transaction takes the place of another in one line, and the line ends as a whole.
 */
function withMessage(kept: readonly KeptMessage[], next: KeptMessage): readonly KeptMessage[] {
  if ('limitsOf' in next) return [...kept, next];
  const { message, txids, sentFrom } = next;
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

/** HACK -- Cat21: the messages that stay until the person closes them, also over a reload. */
export function useKeptMessages() {
  const [kept, setKept] = useState<readonly KeptMessage[]>(readKeptMessages);
  useEffect(() => storeKeptMessages(kept), [kept]);

  const keep = useCallback((message: KeptMessage) => setKept(all => withMessage(all, message)), []);
  const endKept = useCallback(
    (txid: string) => setKept(all => without(all, ({ txids }) => txids.includes(txid))),
    []
  );
  const closeKept = useCallback(() => setKept(all => without(all, () => true)), []);
  return { kept, keep, endKept, closeKept };
}
