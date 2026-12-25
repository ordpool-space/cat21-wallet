import { useSelector } from 'react-redux';

import { renderHook } from '@testing-library/react';

import { shownWallet } from '@app/routes/page-after-unlock';

import { walletWrapper } from './psbt-signing-wallet';

/** What names the wallet, account and network a window of `walletWrapper()` opens with. */
export function walletOfSend() {
  const { result, unmount } = renderHook(() => useSelector(shownWallet), {
    wrapper: walletWrapper(),
  });
  unmount();
  return result.current;
}
