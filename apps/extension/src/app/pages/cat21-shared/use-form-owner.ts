import { useMadeFor } from '@app/common/made-for';

/**
 * The key of a form: the account and the network it was opened for. A cat number, an
 * address and an amount mean something else for another account or on another network, so
 * each of them starts with an empty form.
 */
export function useFormOwner(): string {
  const { accountId, networkId } = useMadeFor();
  return `${accountId}@${networkId}`;
}
