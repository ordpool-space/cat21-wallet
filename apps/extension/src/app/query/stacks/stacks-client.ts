import { stacksClient } from '@leather.io/query';

import { useLeatherNetwork } from '../leather-query-provider';

/* HACK -- Cat21: no Stacks transaction is broadcast from here. */

export function useStacksClient() {
  const network = useLeatherNetwork();
  return stacksClient(network.chain.stacks.url);
}
