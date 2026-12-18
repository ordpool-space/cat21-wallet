import type { OwnedUtxo } from '@leather.io/models';

/* HACK -- Cat21: the plain send's one source of coins. Upstream:
import { useCurrentUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
*/
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';

interface BitcoinUtxosLoaderProps {
  children(utxos: OwnedUtxo[]): React.ReactNode;
}
export function BitcoinUtxosLoader({ children }: BitcoinUtxosLoaderProps) {
  /* HACK -- Cat21: only the coins a plain send may spend. Upstream:
  const { utxos } = useCurrentUtxos();
  return children(utxos.available);
  */
  const { spendable } = usePlainSendCoins();
  return children(spendable);
}
