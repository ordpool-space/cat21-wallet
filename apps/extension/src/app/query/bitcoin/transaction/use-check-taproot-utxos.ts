import { useCallback, useState } from 'react';

import { TransactionInput } from '@scure/btc-signer/psbt';
import { bytesToHex } from '@stacks/common';

import { TaprootUtxoWarningDialog } from '../../../features/dialogs/taproot-utxo-warning-dialog/taproot-utxo-warning-dialog';
import { useCurrentUtxos } from '../utxos/utxos.hooks';

const taprootAddressPrefixes = ['bc1p', 'tb1p', 'bcrt1p'];

function isTaprootAddress(address: string) {
  return taprootAddressPrefixes.some(prefix => address.startsWith(prefix));
}

export function useCheckTaprootUtxos() {
  const [isLoading, setIsLoading] = useState(false);
  /* HACK -- Cat21: the coin state, so the check fails closed. Upstream:
  const { utxos: walletUtxos } = useCurrentUtxos();
  */
  const { utxos: walletUtxos, coinState } = useCurrentUtxos();
  const coinsKnown = coinState.state === 'known';

  const checkIfInputsIncludeTaproot = useCallback(
    async (inputs: TransactionInput[]) => {
      setIsLoading(true);

      try {
        /* HACK -- Cat21: with the coins not read the wallet cannot tell whether
           an input is a taproot coin, so it warns rather than staying quiet. */
        if (!coinsKnown) {
          const { userAcceptedRisk } = await TaprootUtxoWarningDialog.call({
            reason: 'coins-unknown',
          });
          return !userAcceptedRisk;
        }

        const allWalletUtxos = [
          ...walletUtxos.confirmed,
          ...walletUtxos.inbound,
          ...walletUtxos.available,
        ];
        const hasTaprootUtxos = inputs.some(input => {
          if (!input.txid) return false;
          const txid = bytesToHex(input.txid);
          const match = allWalletUtxos.find(u => u.txid === txid && u.vout === input.index);
          if (!match) return false;
          return isTaprootAddress(match.address);
        });

        if (!hasTaprootUtxos) return false;

        /* HACK -- Cat21: names why it warns. Upstream:
        const { userAcceptedRisk } = await TaprootUtxoWarningDialog.call();
        */
        const { userAcceptedRisk } = await TaprootUtxoWarningDialog.call({ reason: 'taproot' });
        return !userAcceptedRisk;
      } finally {
        setIsLoading(false);
      }
    },
    /* HACK -- Cat21: Upstream:
    [walletUtxos]
    */
    [walletUtxos, coinsKnown]
  );

  return { checkIfInputsIncludeTaproot, isLoading };
}
