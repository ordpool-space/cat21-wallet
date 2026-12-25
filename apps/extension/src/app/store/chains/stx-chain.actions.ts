import { stacksRootKeychainToAccountDescriptorV2 } from '@leather.io/stacks';

import { logger } from '@shared/logger';

import { AppThunk, type RootState } from '@app/store';

import { userSwitchesAccount } from '../active/active.slice';
import { selectRootKeychains } from '../in-memory-key/in-memory-key.selectors';
import { selectStacksChain } from './stx-chain.selectors';
import { stxChainSlice } from './stx-chain.slice';

export function createNewAccount(fingerprint: string): AppThunk {
  return (dispatch, getState) => {
    const state = getState();
    const rootKeychains = selectRootKeychains(state);

    const keychain = rootKeychains[fingerprint];

    if (!keychain) {
      logger.error('No keychain found for fingerprint:', { fingerprint });
      throw new Error('Unable to create account. Wallet keychain not found');
    }

    const stxChain = selectStacksChain(state);
    const walletChain = stxChain[fingerprint];
    const highestIndex = walletChain?.highestAccountIndex ?? -1;

    const stacksDescriptor = stacksRootKeychainToAccountDescriptorV2(keychain, highestIndex + 1);

    const newAccountIndex = highestIndex + 1;

    dispatch(
      stxChainSlice.actions.createNewAccount({
        fingerprint,
        descriptor: stacksDescriptor,
      })
    );

    dispatch(
      userSwitchesAccount({
        fingerprint,
        accountIndex: newAccountIndex,
      })
    );

    logger.info('Account created for wallet', {
      fingerprint,
      accountIndex: newAccountIndex,
    });
  };
}

/**
 * HACK -- Cat21: takes back an account that was made but not stored, so that this window shows
 * no address of it. `before` is the state from before it was made.
 */
export function takeBackNewAccount(before: Pick<RootState, 'active' | 'chains'>): AppThunk {
  return dispatch => {
    const { account } = before.active;
    if (!account) return;
    const accountIndex = before.chains.stx[account.fingerprint]?.highestAccountIndex ?? 0;
    dispatch(
      stxChainSlice.actions.restoreAccountIndex({ fingerprint: account.fingerprint, accountIndex })
    );
    dispatch(userSwitchesAccount(account));
  };
}
