import { useQuery } from '@tanstack/react-query';

import type { BitcoinTx } from '@leather.io/models';

import { useSignalWhileShown } from '@app/common/hooks/use-signal-while-shown';
import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import { contentIndexEndpoints } from '@app/features/plain-send-coins/content-index-endpoints';
import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useBitcoinScureLibNetworkConfig } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { useBitcoinPayerFromInput } from '@app/store/accounts/blockchain/bitcoin/bitcoin-payer';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { type BumpCheck, checkBump } from './cat21-bump-guard';
import { readEvictableDescendants } from './cat21-rbf-descendants';
import { esploraDescendantPort, readIsConfirmed } from './esplora-descendant-port';
import { useReadOwnAddresses } from './use-own-addresses';

type BumpCheckState = BumpCheck | { status: 'checking' };

/**
 * Whether the fee of `tx` may be raised (`checkBump`): `state` for the dialog,
 * read when it opens, and `check` for a fresh answer right before signing.
 */
export function useBumpCheck(
  tx: BitcoinTx,
  paymentAddress: string
): { state: BumpCheckState; check(): Promise<BumpCheck> } {
  const { readFreshUtxos } = useCurrentNativeSegwitUtxos();
  const payerFromCoin = useBitcoinPayerFromInput();
  const network = useBitcoinScureLibNetworkConfig();
  const readOwnAddresses = useReadOwnAddresses();
  const { mode, bitcoinUrl } = useCurrentNetwork().chain.bitcoin;
  const endpoints = contentIndexEndpoints(mode);
  // Coin checks of a dialog that is closed, or of another account, do not start.
  const checksSignal = useSignalWhileShown(paymentAddress);

  function check(signalNow: () => AbortSignal) {
    return checkBump({
      tx,
      paymentAddress,
      readOwnAddresses,
      network,
      readDescendants: () =>
        readEvictableDescendants(
          tx.txid,
          tx.vout.length,
          esploraDescendantPort(bitcoinUrl),
          readOwnAddresses
        ),
      async readCoins() {
        const { available, outbound } = await readFreshUtxos();
        return [...available, ...outbound];
      },
      payerOf(coin) {
        const { address, payment, keyOrigin } = payerFromCoin(coin);
        return { address, script: payment.script, keyOrigin };
      },
      classify:
        endpoints && (outpoint => classifyOutpointAt(outpoint, endpoints, { signal: signalNow() })),
      isConfirmed: txid => readIsConfirmed(bitcoinUrl, txid),
    });
  }

  // The head starts with `cat21-ord-`, so the persisted cache leaves it out.
  const query = useQuery({
    queryKey: ['cat21-ord-bump-check', endpoints, paymentAddress, tx.txid],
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
