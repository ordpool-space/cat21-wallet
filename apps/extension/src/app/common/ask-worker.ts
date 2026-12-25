import { z } from 'zod';

import { delay } from '@leather.io/utils';

import { InternalMethods } from '@shared/message-types';
import { sendMessage } from '@shared/messages';
import { CHANGE_LIMIT_MS, StoredWalletError } from '@shared/storage/wallet-of-window';

/** The worker ends its own wait first, and its answer still arrives. */
const ANSWER_LIMIT_MS = CHANGE_LIMIT_MS + 2_000;

const answerSchema = z.union([
  z.object({ result: z.literal('done') }),
  z.object({
    result: z.literal('refused'),
    refusal: z.enum(['changed', 'unreadable', 'silent', 'unknown']),
  }),
]);

async function ask(
  method: InternalMethods.RemoveWallet | InternalMethods.EndWalletUse,
  walletId: string | null
) {
  // The message leaves in this step, so it is on its way also when the page closes now.
  const asked: Promise<unknown> = sendMessage({ method, payload: { walletId } });
  const answer = await Promise.race([asked, delay(ANSWER_LIMIT_MS)]).catch((cause: unknown) => {
    throw new StoredWalletError('unknown', { cause });
  });
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success) throw new StoredWalletError('unknown');
  if (parsed.data.result === 'refused') throw new StoredWalletError(parsed.data.refusal);
}

/** Has the service worker remove the wallet, and waits until it says that it is gone. */
export function askToRemoveWallet(walletId: string | null) {
  return ask(InternalMethods.RemoveWallet, walletId);
}

/** Has the service worker end what is under way for the wallet, before another takes its place. */
export function askToEndWalletUse(walletId: string | null) {
  return ask(InternalMethods.EndWalletUse, walletId);
}
