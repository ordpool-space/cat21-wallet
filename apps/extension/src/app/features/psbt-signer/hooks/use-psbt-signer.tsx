import { useMemo } from 'react';

import { hexToBytes } from '@noble/hashes/utils';
import * as btc from '@scure/btc-signer';
import { RawPSBTV0, RawPSBTV2 } from '@scure/btc-signer/psbt';

import { getPsbtTxInputs } from '@leather.io/bitcoin';
import { isString } from '@leather.io/utils';

import { logger } from '@shared/logger';

import {
  useAddTapInternalKeysIfMissing,
  useSignBitcoinTx,
} from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';

import type { SigningRequest } from '../psbt-signing-plan';
import type { ApprovedCoin } from '../psbt-signing.types';
import { usePsbtSigningGate } from './use-psbt-signing-gate';

export type RawPsbt = ReturnType<typeof RawPSBTV0.decode>;

interface SignPsbtArgs {
  allowedSighash?: number[];
  /* HACK -- Cat21: the signer works out itself which inputs to sign, from the
   * request and the coins the person approved. Upstream:
   * signingConfig: BitcoinInputSigningConfig[]; */
  approvedCoins: ApprovedCoin[];
  request: SigningRequest;
  tx: btc.Transaction;
}
export function usePsbtSigner() {
  const addMissingTapInteralKeys = useAddTapInternalKeysIfMissing();
  const signBitcoinTx = useSignBitcoinTx();
  const passSigningGate = usePsbtSigningGate();

  return useMemo(
    () => ({
      // HACK -- Cat21: signs the approved coins only, each read afresh from the
      // network right before. Upstream:
      // async signPsbt({ allowedSighash, signingConfig, tx }: SignPsbtArgs) {
      async signPsbt({ allowedSighash, approvedCoins, request, tx }: SignPsbtArgs) {
        const signingConfig = await passSigningGate(getPsbtTxInputs(tx), request, approvedCoins);
        // Nothing in the request is the wallet's: the PSBT goes back as it came.
        if (signingConfig.length === 0) return tx;
        addMissingTapInteralKeys(tx, signingConfig);
        return signBitcoinTx(tx.toPSBT(), signingConfig, allowedSighash);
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
          logger.error(`Unable to decode PSBT as v0, trying v2, ${e1}`);
          try {
            return RawPSBTV2.decode(bytes);
          } catch (e2) {
            throw new Error(`Unable to decode PSBT, ${e1 ?? e2}`);
          }
        }
      },
    }),
    [addMissingTapInteralKeys, passSigningGate, signBitcoinTx]
  );
}
