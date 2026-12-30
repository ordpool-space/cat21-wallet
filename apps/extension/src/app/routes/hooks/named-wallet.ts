import { z } from 'zod';

const messageSchema = z.object({ walletId: z.string() });

/** The wallet another window has locked or removed; null when its message names none. */
export function walletNamedIn(message: unknown): string | null {
  const parsed = messageSchema.safeParse(message);
  return parsed.success ? parsed.data.walletId : null;
}
