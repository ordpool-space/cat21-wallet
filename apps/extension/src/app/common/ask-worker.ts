import { z } from 'zod';

import { InternalMethods } from '@shared/message-types';
import { sendMessage } from '@shared/messages';
import { StoredWalletError } from '@shared/storage/wallet-of-window';

const answerSchema = z.union([
  z.object({ result: z.literal('done') }),
  z.object({
    result: z.literal('refused'),
    refusal: z.enum(['changed', 'unreadable', 'silent', 'unknown']),
  }),
]);

/** Has the service worker remove the wallet, and waits until it says that it is gone. */
export async function askToRemoveWallet(walletId: string | null) {
  // The message leaves in this step, so it is on its way also when the page closes now.
  const asked: Promise<unknown> = sendMessage({
    method: InternalMethods.RemoveWallet,
    payload: { walletId },
  });
  const answer = await asked.catch((cause: unknown) => {
    throw new StoredWalletError('unknown', { cause });
  });
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success) throw new StoredWalletError('unknown');
  if (parsed.data.result === 'refused') throw new StoredWalletError(parsed.data.refusal);
}
