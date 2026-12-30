import { useQuery } from '@tanstack/react-query';

import { useSignalWhileShown } from '@app/common/hooks/use-signal-while-shown';
import { classifyReplacedInputAt } from '@app/features/plain-send-coins/classify-coin';
import { contentIndexEndpoints } from '@app/features/plain-send-coins/content-index-endpoints';
import { readCoinsOnNetwork } from '@app/features/psbt-signer/coin-on-network';
import { useSigningNetwork } from '@app/features/psbt-signer/hooks/use-signing-network';
import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useBitcoinScureLibNetworkConfig } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { useBitcoinPayerFromInput } from '@app/store/accounts/blockchain/bitcoin/bitcoin-payer';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { type BumpCheck, checkBump } from './cat21-bump-guard';
import { readEvictableDescendants } from './cat21-rbf-descendants';
import { esploraDescendantPort, readIsConfirmed } from './esplora-descendant-port';
import type { OriginalRead } from './read-original';
import { useReadOwnAddresses } from './use-own-addresses';

type BumpCheckState = BumpCheck | { status: 'checking' };

/**
 * Whether the fee of the transaction read may be raised (`checkBump`): `state` for the
 * dialog, read when it opens, and `check` for a fresh answer right before signing. Both are
 * about the same bytes, so the transaction shown is the one replaced.
 */
export function useBumpCheck(
  txid: string,
  original: OriginalRead | { status: 'reading' },
  paymentAddress: string
): { state: BumpCheckState; check(): Promise<BumpCheck> } {
  const { readFreshUtxos } = useCurrentNativeSegwitUtxos();
  const payerFromCoin = useBitcoinPayerFromInput();
  const network = useBitcoinScureLibNetworkConfig();
  const signingNetwork = useSigningNetwork();
  const readOwnAddresses = useReadOwnAddresses();
  const { mode, bitcoinUrl } = useCurrentNetwork().chain.bitcoin;
  const endpoints = contentIndexEndpoints(mode);
  // Coin checks of a dialog that is closed, or of another account, do not start.
  const checksSignal = useSignalWhileShown(paymentAddress);

  async function check(signalNow: () => AbortSignal): Promise<BumpCheck> {
    if (original.status === 'reading') {
      throw new Error('The transaction is still being read.');
    }
    return checkBump({
      read: original,
      paymentAddress,
      readOwnAddresses,
      network,
      readDescendants: ({ txid: replaced, outputs }) =>
        readEvictableDescendants(
          replaced,
          outputs.length,
          esploraDescendantPort(bitcoinUrl),
          readOwnAddresses
        ),
      readParents: coins => readCoinsOnNetwork(coins, signingNetwork),
      async readCoins() {
        const { available, outbound } = await readFreshUtxos();
        return [...available, ...outbound];
      },
      payerOf(coin) {
        const { address, payment, publicKey, keyOrigin } = payerFromCoin(coin);
        return { address, script: payment.script, publicKey, keyOrigin };
      },
      classify:
        endpoints &&
        (outpoint =>
          classifyReplacedInputAt(outpoint, endpoints, {
            esploraApiUrl: bitcoinUrl,
            pendingTxid: txid,
            signal: signalNow(),
          })),
      isConfirmed: txid => readIsConfirmed(bitcoinUrl, txid),
    });
  }

  // The head starts with `cat21-ord-`, so the persisted cache leaves it out.
  const query = useQuery({
    queryKey: ['cat21-ord-bump-check', endpoints, paymentAddress, txid],
    enabled: original.status !== 'reading',
    // React Query drops a run whose dialog is closed, so a check that was given
    // up is never the answer the next dialog shows.
    queryFn: ({ signal }) => check(() => signal),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return {
    state: query.isFetching || !query.data ? { status: 'checking' } : query.data,
    check: () => check(checksSignal),
  };
}
