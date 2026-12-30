import { useCurrentAccountId } from '@app/store/accounts/account';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

/** The account and the network a send form is filled in for, as one text to compare. */
export function useFilledInFor() {
  const { fingerprint, accountIndex } = useCurrentAccountId();
  const { id } = useCurrentNetwork();
  return JSON.stringify([fingerprint, accountIndex, id]);
}
