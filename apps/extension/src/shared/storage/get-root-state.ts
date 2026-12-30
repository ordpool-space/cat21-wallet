import type { RootState } from '@app/store';

/** HACK -- Cat21: the stored state is there and cannot be read, which is not "no wallet". */
export class RootStateUnreadableError extends Error {
  constructor(options?: { cause: unknown }) {
    super('The wallet could not read its own state. Try again.', options);
    this.name = 'RootStateUnreadableError';
  }
}

function hasWallets(root: unknown): root is RootState {
  const wallets = Object(Object(root).wallets);
  return typeof wallets.entities === 'object' && wallets.entities !== null;
}

export async function getRootState() {
  /* HACK -- Cat21: see `RootStateUnreadableError`. Upstream:
  const storage = await chrome.storage.local.get(['persist:root']);
  if (!storage || !storage['persist:root']) return null;
  return storage['persist:root'] as RootState;
  */
  const storage = await chrome.storage.local.get(['persist:root']).catch((cause: unknown) => {
    throw new RootStateUnreadableError({ cause });
  });
  const root: unknown = storage['persist:root'];
  if (root === undefined || root === null) return null;
  if (!hasWallets(root)) throw new RootStateUnreadableError();
  return root;
}
