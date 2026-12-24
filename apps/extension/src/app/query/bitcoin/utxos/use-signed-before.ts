import { useQuery } from '@tanstack/react-query';

import { askTouchedAmong } from '@shared/cat21/send-messages';

/** Starts with `cat21-ord-`, so the persisted query cache leaves it out: the key holds outpoints. */
const signedBeforeQuery = 'cat21-ord-signed-before';

/**
 * Whether the wallet signed for one of the coins a send spends before, for a transaction
 * the network no longer knows (`SIGNED_BEFORE`). A send waits while this is read. When it
 * cannot be read, nothing is said here: the send reads the same notes, and says why it
 * does not go.
 */
export function useSignedBefore(outpoints: string[]): { isReading: boolean; isSigned: boolean } {
  const { data, isPending } = useQuery({
    queryKey: [signedBeforeQuery, outpoints],
    queryFn: async () => {
      const { freed } = await askTouchedAmong(info => chrome.runtime.connect(info), outpoints);
      return freed.size > 0;
    },
    enabled: outpoints.length > 0,
    retry: false,
    // Each window reads it once for itself, as the coins were when it opened.
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return { isReading: outpoints.length > 0 && isPending, isSigned: data === true };
}
