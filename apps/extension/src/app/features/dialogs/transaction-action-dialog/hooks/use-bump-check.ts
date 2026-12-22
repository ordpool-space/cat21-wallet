import { useQuery } from '@tanstack/react-query';

import type { BitcoinTx } from '@leather.io/models';
import { getBitcoinTransactionsService } from '@leather.io/services';

import { classifyOutpointAt } from '@app/features/plain-send-coins/classify-coin';
import { contentIndexEndpoints } from '@app/features/plain-send-coins/content-index-endpoints';
import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useAccountRequest } from '@app/services/accounts/use-account-request';
import { useBitcoinScureLibNetworkConfig } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
import { useBitcoinPayerFromInput } from '@app/store/accounts/blockchain/bitcoin/bitcoin-payer';
import { useCurrentAccountTaprootIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { type BumpCheck, checkBump } from './cat21-bump-guard';
import { readEvictableDescendants } from './cat21-rbf-descendants';
import { esploraDescendantPort, readIsConfirmed } from './esplora-descendant-port';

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
  const { address: ordinalsAddress } = useCurrentAccountTaprootIndexZeroPayer();
  const network = useBitcoinScureLibNetworkConfig();
  const { account } = useAccountRequest();
  const { mode, bitcoinUrl } = useCurrentNetwork().chain.bitcoin;
  const endpoints = contentIndexEndpoints(mode);

  /** Every address of the account its history names, and the two it always has. */
  async function readOwnAddresses() {
    const history = await getBitcoinTransactionsService().getAccountTransactions(account);
    const named = history
      .flatMap(({ vin, vout }) => [...vin, ...vout])
      .flatMap(({ owned, address }) => (owned && address ? [address] : []));
    return [paymentAddress, ordinalsAddress, ...named];
  }

  function check() {
    return checkBump({
      tx,
      paymentAddress,
      ordinalsAddress,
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
      classify: endpoints && (outpoint => classifyOutpointAt(outpoint, endpoints)),
      isConfirmed: txid => readIsConfirmed(bitcoinUrl, txid),
    });
  }

  // The head starts with `cat21-ord-`, so the persisted cache leaves it out.
  const query = useQuery({
    queryKey: ['cat21-ord-bump-check', endpoints, paymentAddress, tx.txid],
    queryFn: check,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return { state: query.isFetching || !query.data ? { status: 'checking' } : query.data, check };
}
