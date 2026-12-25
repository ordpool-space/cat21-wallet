import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';

import * as btc from '@scure/btc-signer';

import { btcToSat } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';

import { typedSend } from '@app/features/popup-send-form-restoration/typed-send';
import { useBitcoinScureLibNetworkConfig } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';

import { useSentFrom } from './hooks/use-send-result';
import { pageAfterUnlock } from './page-after-unlock';
import { type PaidPayment, type Payment, isUnderWay, listenToPaid } from './paid-payments';

type Network = ReturnType<typeof useBitcoinScureLibNetworkConfig>;

/** What the address pays to: two ways to write one address are the same. */
function scriptOf(address: string, network: Network) {
  try {
    return btc.OutScript.encode(btc.Address(network).decode(address)).join();
  } catch {
    // No address of this network, as while somebody types one: it is the same as nothing else.
    return null;
  }
}

/** As the send reads them. The amount of a "send max" is no entry: it follows from the fee. */
function isSamePayment(open: Payment, paid: Payment, network: Network) {
  const script = scriptOf(open.recipient, network);
  if (script === null || script !== scriptOf(paid.recipient, network)) return false;
  return open.isSendingMax
    ? paid.isSendingMax
    : btcToSat(open.amount).isEqualTo(btcToSat(paid.amount));
}

/**
 * HACK -- Cat21: the form, the page of the fees and the review of a payment are steps of paying
 * it. When its result comes while one of them is open, and it was sent or may have been, the home
 * page takes the place of that page, so nobody is asked to pay it again. A review page that sends
 * the payment itself stays for its own result.
 */
export function useLeaveOncePaid() {
  const { pathname, state } = useLocation();
  const navigate = useNavigate();
  const sentFrom = useSentFrom();
  const network = useBitcoinScureLibNetworkConfig();
  useEffect(
    () =>
      listenToPaid((paid: PaidPayment) => {
        if (paid.of !== sentFrom() || isUnderWay(state?.tx)) return;
        // What a person typed is newer than what the form was opened with.
        const { state: held = {} } = pageAfterUnlock({ pathname, state: typedSend() ?? state });
        const { recipient, amount } = Object(held.values ?? held);
        const open = { recipient, amount, isSendingMax: held.isSendingMax === true };
        if (isSamePayment(open, paid, network)) void navigate(RouteUrls.Home, { replace: true });
      }),
    [pathname, state, navigate, sentFrom, network]
  );
}
