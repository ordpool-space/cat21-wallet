import { useMemo } from 'react';

import { hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { RawPSBTV0, RawPSBTV2 } from '@scure/btc-signer/psbt';

import { isString } from '@leather.io/utils';

import { logger } from '@shared/logger';

// HACK -- Cat21: see signPsbt.
import { useWalletType } from '@app/common/use-wallet-type';
import {
  useAddTapInternalKeysIfMissing,
  useSignBitcoinTx,
} from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';

import type { SigningRequest } from '../psbt-signing-plan';
import type { RequestApproval } from '../psbt-signing.types';
import { RequestClosedError } from '../request-closed-error';
import { assertSignedAsShown } from '../signed-as-shown';
import { useAddressOfScript } from './use-address-of-script';
import { useCheckAddresses } from './use-check-addresses';
import { usePsbtSigningGate } from './use-psbt-signing-gate';

export type RawPsbt = ReturnType<typeof RawPSBTV0.decode>;

interface SignPsbtArgs {
  allowedSighash?: number[];
  /* HACK -- Cat21: the signer works out itself which inputs to sign, from the
   * request and the coins the person approved. Upstream:
   * signingConfig: BitcoinInputSigningConfig[]; */
  approval: RequestApproval;
  request: SigningRequest;
  tx: btc.Transaction;
}
export function usePsbtSigner() {
  const addMissingTapInteralKeys = useAddTapInternalKeysIfMissing();
  const signBitcoinTx = useSignBitcoinTx();
  const { whenWallet } = useWalletType();
  const passSigningGate = usePsbtSigningGate();
  const addressOf = useAddressOfScript();
  const readOurAddresses = useCheckAddresses();

  return useMemo(
    () => ({
      // HACK -- Cat21: signs the approved coins only, each read afresh from the
      // network right before. Upstream:
      // async signPsbt({ allowedSighash, signingConfig, tx }: SignPsbtArgs) {
      async signPsbt({ allowedSighash, approval, request, tx }: SignPsbtArgs) {
        const wallet = await readOurAddresses();
        const { signingConfig, coins } = await passSigningGate({
          tx,
          request,
          allowedSighash,
          approval,
        });
        // Every input asked for already carries our signature.
        if (signingConfig.length === 0) return tx;
        addMissingTapInteralKeys(tx, signingConfig);
        // HACK -- Cat21: the finished signatures are the ones the dialog showed, or nobody
        // gets them. Upstream: return signBitcoinTx(tx.toPSBT(), signingConfig);
        const signed = await signBitcoinTx(tx.toPSBT(), signingConfig, allowedSighash);
        // The stored wallet is read once more before a signature. A dialog closed meanwhile
        // gets none; on a Ledger the device asks the person.
        const isSignedHere = whenWallet({ software: true, ledger: false });
        if (isSignedHere && !approval.isOpen()) throw new RequestClosedError();
        assertSignedAsShown(tx, signed, approval.shown, { coins, wallet, addressOf });
        return signed;
      },
      getPsbtAsTransaction(psbt: string | Uint8Array) {
        const bytes = isString(psbt) ? hexToBytes(psbt) : psbt;
        return btc.Transaction.fromPSBT(bytes);
      },
      getRawPsbt(psbt: string | Uint8Array) {
        const bytes = isString(psbt) ? hexToBytes(psbt) : psbt;
        try {
          return RawPSBTV0.decode(bytes);
        } catch (e1) {
          /* HACK -- Cat21: a fixed message, see `log-entry.ts`. Upstream:
          logger.error(`Unable to decode PSBT as v0, trying v2, ${e1}`);
          */
          logger.error('Unable to decode PSBT as v0, trying v2', e1);
          try {
            return RawPSBTV2.decode(bytes);
          } catch (e2) {
            throw new Error(`Unable to decode PSBT, ${e1 ?? e2}`);
          }
        }
      },
    }),
    [
      addMissingTapInteralKeys,
      addressOf,
      passSigningGate,
      readOurAddresses,
      signBitcoinTx,
      whenWallet,
    ]
  );
}
