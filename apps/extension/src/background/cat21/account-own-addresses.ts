import type { Cat21AccountContext } from './cat21-rpc.service';

/**
 * The addresses a mint may count as the wallet's own (the SDK's
 * `ownAddresses`): the signing account's payment and ordinals addresses, from
 * the wallet's own account context. Never from an intent, a request or user
 * input: every address here turns a confirmation into information.
 */
export function accountOwnAddresses(account: Cat21AccountContext): string[] {
  return [account.paymentAddress, account.ordinalsAddress ?? ''].filter(
    address => address.length > 0
  );
}
