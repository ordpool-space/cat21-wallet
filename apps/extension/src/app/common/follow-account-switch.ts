import type { AccountId } from '@leather.io/models';

import { store } from '@app/store';
import { userSwitchesAccount } from '@app/store/active/active.slice';
import { selectWalletAccountRefTree } from '@app/store/common/wallet-type.selectors';

import { phraseToRestore } from './phrase-to-restore';

/** Whether this window has a Secret Key that no stored wallet of it holds yet. */
function hasUnstoredWords() {
  const { inMemoryKeys, softwareKeys } = store.getState();
  return (
    phraseToRestore() !== null ||
    Object.keys(inMemoryKeys.keys).some(id => !Object.hasOwn(softwareKeys.entities, id))
  );
}

/**
 * Switches to the account another window has switched to, when the wallet of this one has it.
 * Every wallet has an account 0, so the number counts only together with the fingerprint. In
 * every other case nothing changes: this window would have no key for the account, and could no
 * longer show its own Secret Key.
 */
export function followAccountSwitch({ fingerprint, accountIndex }: AccountId) {
  if (hasUnstoredWords()) return;
  const accounts = selectWalletAccountRefTree(store.getState()).flatMap(wallet => wallet.accounts);
  const own = accounts.find(
    account => account.fingerprint === fingerprint && account.accountIndex === accountIndex
  );
  if (own) store.dispatch(userSwitchesAccount(own));
}
