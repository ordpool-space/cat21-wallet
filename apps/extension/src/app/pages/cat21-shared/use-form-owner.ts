import { useCurrentAccountId } from '@app/store/accounts/account';
import { useCurrentNetworkId } from '@app/store/networks/networks.selectors';

/**
 * The key of a cat form: the account and the network it was opened for. A cat
 * number, an address and an amount mean something else for another account or
 * on another network, so each of them starts with an empty form.
 */
export function useFormOwner(): string {
  const { fingerprint, accountIndex } = useCurrentAccountId();
  const network = useCurrentNetworkId();
  return `${fingerprint}:${accountIndex}@${network}`;
}
