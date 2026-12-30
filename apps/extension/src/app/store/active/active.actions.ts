import type { ThunkAction, UnknownAction } from '@reduxjs/toolkit';

import type { AccountId } from '@leather.io/models';
import { userRemovesWallet } from '@leather.io/state/wallet';

// HACK -- Cat21: see `userChoosesAccount`.
import { keepChosen } from '@shared/storage/wallet-of-window';

import { AppThunk, type RootState } from '..';
import { selectAllWallets } from '../wallets/wallet.selectors';
import { selectActiveAccount } from './active.selectors';
import { userSwitchesAccount } from './active.slice';

/**
 * HACK -- Cat21: switches to the account a person chose in this window. It becomes the stored one
 * also when the window showed it already, because another window can have stored another one. The
 * account is a new object, without which the same one again would be no change and not stored.
 */
export function userChoosesAccount({
  fingerprint,
  accountIndex,
}: AccountId): ThunkAction<UnknownAction, RootState, unknown, UnknownAction> {
  return (dispatch, getState) => {
    const action = dispatch(userSwitchesAccount({ fingerprint, accountIndex }));
    keepChosen(getState().active);
    return action;
  };
}

// ts-unused-exports:disable-next-line
export function removeWalletAndUpdateActive(fingerprint: string): AppThunk {
  return (dispatch, getState) => {
    const state = getState();
    const activeAccount = selectActiveAccount(state);
    const allWallets = selectAllWallets(state);

    dispatch(userRemovesWallet({ fingerprint }));

    if (activeAccount?.fingerprint === fingerprint) {
      const remainingWallet = allWallets.find(w => w.fingerprint !== fingerprint);
      if (remainingWallet) {
        dispatch(
          userSwitchesAccount({ fingerprint: remainingWallet.fingerprint, accountIndex: 0 })
        );
      } else {
        dispatch(userSwitchesAccount(null));
      }
    }
  };
}
