import { useQuery } from '@tanstack/react-query';

import { askSentBytes } from '@shared/cat21/send-messages';

import { useBitcoinScureLibNetworkConfig } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { type OriginalRead, fetchTransactionHex, readOriginalTransaction } from './read-original';

/** The waiting transaction from its bytes, read once each time the dialog opens. */
export function useOriginalTransaction(txid: string): OriginalRead | { status: 'reading' } {
  const network = useBitcoinScureLibNetworkConfig();
  const { id: networkId, chain } = useCurrentNetwork();
  const { bitcoinUrl } = chain.bitcoin;
  // The head starts with `cat21-ord-`, so the persisted cache leaves it out.
  const { data } = useQuery({
    queryKey: ['cat21-ord-original-transaction', networkId, bitcoinUrl, network, txid],
    queryFn: ({ signal }) =>
      readOriginalTransaction({
        txid,
        network,
        readKept: () => askSentBytes(info => chrome.runtime.connect(info), networkId, txid),
        readFromServer: () => fetchTransactionHex(bitcoinUrl, txid, signal),
      }),
    gcTime: 0,
    retry: false,
    // What is shown is what is signed, so it stays the same while the dialog is open.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return data ?? { status: 'reading' };
}
