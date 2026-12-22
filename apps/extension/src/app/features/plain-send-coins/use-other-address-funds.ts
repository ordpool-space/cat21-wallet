import type { OwnedUtxo } from '@leather.io/models';

import { type OtherAddressFunds, otherAddressFunds } from '@shared/cat21/other-address-funds';

import { useBitcoinFeeRates } from '@app/query/bitcoin/fees/bitcoin-fee-rates.hooks';

import { sendableSats } from './other-address-sats';
import { coinOutpoint } from './plain-send-coins.model';
import { useCoinScans, useContentCheck } from './use-plain-send-coins';

interface UseOtherAddressFundsArgs {
  /** The free coins at other addresses of the account. */
  coins: OwnedUtxo[];
  paymentAddress: string;
  /** Whether they are scanned: only when the payment address does not cover the action. */
  enabled: boolean;
}

/**
 * What the dialog says about sats at other addresses, over the send form's own
 * scans. Null when not `enabled`, while a scan or the fee rate is out, when the rate could not be
 * read, and when the send form would send none of them.
 */
export function useOtherAddressFunds({
  coins,
  paymentAddress,
  enabled,
}: UseOtherAddressFundsArgs): OtherAddressFunds | null {
  const { contentCheck, endpoints } = useContentCheck();
  const isAsked = enabled && coins.length > 0;
  const scans = useCoinScans(coins.map(coinOutpoint), endpoints, isAsked);
  const { data: rates } = useBitcoinFeeRates({ enabled: isAsked });
  if (!rates || !isAsked) return null;
  const sats = sendableSats({
    coins,
    paymentAddress,
    contentCheck,
    scanOf: coin => scans.scanOf(coinOutpoint(coin)),
    feeRate: rates.standard.rate,
  });
  return sats === null ? null : otherAddressFunds(sats, paymentAddress);
}
