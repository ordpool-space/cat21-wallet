import type * as WalletOfWindow from '@shared/storage/wallet-of-window';

type Page = typeof WalletOfWindow;
type Replacement = Parameters<Page['replaceStoredWallet']>[1];

/** No second copy and no notes: what a step does to the stored wallet alone. */
const nothingBeside: WalletOfWindow.Beside = {
  beforeStoring: () => Promise.resolve({}),
  afterStoring: () => Promise.resolve(),
  notStored: () => Promise.resolve(),
  beforeRemoval: () => Promise.resolve({}),
  afterRemoval: () => Promise.resolve(),
  notRemoved: () => Promise.resolve(),
  whenNotDone: () => undefined,
};

/** The module of one window, whose steps know of nothing beside the stored wallet. */
export function withNothingBeside(page: Page) {
  return {
    ...page,
    writeOwnState: (root: unknown) => page.writeOwnState(root, nothingBeside),
    createStoredWallet: (
      ...[root, beforeWrite, fresh]: [unknown, () => void, () => Record<string, unknown>]
    ) => page.createStoredWallet(root, beforeWrite, fresh, nothingBeside),
    replaceStoredWallet: (root: unknown, replacement: Omit<Replacement, 'beside'>) =>
      page.replaceStoredWallet(root, { ...replacement, beside: nothingBeside }),
    removeStoredWallet: (
      ...[which, removal]: [
        Parameters<Page['removeStoredWallet']>[0],
        Parameters<Page['removeStoredWallet']>[1],
      ]
    ) => page.removeStoredWallet(which, removal, nothingBeside),
  };
}
