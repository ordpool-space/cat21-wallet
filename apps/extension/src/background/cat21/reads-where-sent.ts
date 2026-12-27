import type { NetworkConfiguration } from '@leather.io/models';

import type { SentOn } from '@shared/cat21/spent-outpoints';

import {
  type CoinQuestion,
  type TransactionQuestion,
  readCoinSpend,
  readTransaction,
  readWhereabouts,
} from './outspend-read';

/**
 * What became of a coin or a transaction, asked at the server it was sent to, whatever
 * network the wallet is on by then: another one may not know the transaction, and has no
 * business hearing of it. Once the person removed that network, or gave it another server,
 * nobody is asked, and each question rejects.
 */
export function readsWhereItWasSent(
  networkOf: (networkId: string) => Promise<NetworkConfiguration | undefined>
) {
  async function serverOf({ networkId, bitcoinUrl }: SentOn): Promise<string> {
    const network = await networkOf(networkId);
    if (network?.chain.bitcoin.bitcoinUrl !== bitcoinUrl) {
      throw new Error('The network it was sent on is not in the wallet any more');
    }
    return bitcoinUrl;
  }
  return {
    readSpend: async (sentOn: SentOn, question: CoinQuestion) =>
      readCoinSpend(await serverOf(sentOn), question),
    readWhereabouts: async (sentOn: SentOn, question: TransactionQuestion) =>
      readWhereabouts(await serverOf(sentOn), question),
    readTransaction: async (sentOn: SentOn, txid: string) =>
      readTransaction(await serverOf(sentOn), txid),
  };
}
