import { useCallback } from 'react';

import type * as btc from '@scure/btc-signer';

import {
  getPsbtTxInputs,
  getPsbtTxOutputs,
  makeNativeSegwitAddressIndexDerivationPath,
  makeTaprootAddressIndexDerivationPath,
} from '@leather.io/bitcoin';

import { askStandingOf } from '@shared/cat21/send-messages';
import type { BitcoinInputSigningConfig } from '@shared/crypto/bitcoin/signer-config';

import { assertSigningOwnWallet } from '@app/common/assert-signing-own-wallet';
import { useSignedFor } from '@app/common/made-for';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { noteSigning } from '@app/store/unlock-id';

import {
  assertCoinsApproved,
  coinOnNetworkCopy,
  refusalOfAmounts,
  signingWaitMs,
} from '../coin-on-network';
import { refusalAfterConfirm } from '../coin-standing';
import { refusalOfExistingSignatures } from '../existing-signature';
import { type SigningRequest, planPsbtSigning } from '../psbt-signing-plan';
import type { CoinOnNetwork, RequestApproval } from '../psbt-signing.types';
import { RequestClosedError } from '../request-closed-error';
import { txidBeforeSigning } from '../transaction-to-note';
import { useOwnPublicKeys } from './use-own-public-keys';
import { useSigningNetwork } from './use-signing-network';

const makeDerivationPath = {
  segwit: makeNativeSegwitAddressIndexDerivationPath,
  taproot: makeTaprootAddressIndexDerivationPath,
};

interface PassSigningGateArgs {
  tx: btc.Transaction;
  request: SigningRequest;
  allowedSighash: number[] | undefined;
  approval: RequestApproval;
}

interface PassedSigningGate {
  /** The inputs that still need our signature, and no other. */
  signingConfig: BitcoinInputSigningConfig[];
  /** What the network just said about each coin, for the check of the signatures. */
  coins: ReadonlyMap<string, CoinOnNetwork>;
}

/**
 * What every signature a site asks for passes right before it is made, in the
 * software and the Ledger path alike: the inputs to sign are worked out from
 * the PSBT again, every coin the request spends has to be one the dialog
 * showed and is read afresh from the network, none is spent by another
 * transaction or signed for since the dialog said so, the window's wallet is still the
 * stored one, on the account and the network that are set where the request
 * names none, the dialog is still open after these reads, and the outputs take
 * no more than the coins hold. Throws the sentence that says why nothing is signed.
 */
export function usePsbtSigningGate() {
  const { accountIndex } = useCurrentAccountId();
  const network = useSigningNetwork();
  const signedFor = useSignedFor();
  const { segwit, taproot } = useOwnPublicKeys();

  return useCallback(
    async ({
      tx,
      request,
      allowedSighash,
      approval,
    }: PassSigningGateArgs): Promise<PassedSigningGate> => {
      const keys = { segwit, taproot };
      const outputs = getPsbtTxOutputs(tx);
      const plan = planPsbtSigning(getPsbtTxInputs(tx), outputs, keys, request, allowedSighash);
      if (plan.refusal) throw new Error(plan.refusal);
      async function readApproved() {
        const { coins, isOpen, wait } = approval;
        try {
          return await assertCoinsApproved(plan, coins, network, wait?.signal);
        } catch (e) {
          // Cancel ended the read, so its result says nothing about the coins.
          if (wait && !isOpen()) throw new RequestClosedError();
          throw e;
        }
      }
      /** Why the coins are not signed for, by what else spends them now; null when they are. */
      async function refusalOfStanding(): Promise<Error | null> {
        const { isOpen, standing, wait } = approval;
        const outpoints = plan.targets.map(({ outpoint }) => outpoint);
        if (outpoints.length === 0) return null;
        const question = {
          outpoints,
          txid: txidBeforeSigning(tx),
          networkId: signedFor.networkId,
        };
        try {
          // Confirm is busy and Cancel is off meanwhile, so the wait has an end in any case.
          const now = await askStandingOf(
            info => chrome.runtime.connect(info),
            question,
            wait?.signal ?? AbortSignal.timeout(signingWaitMs)
          );
          const refusal = refusalAfterConfirm(now, standing);
          return refusal === null ? null : new Error(refusal);
        } catch (cause) {
          if (wait && !isOpen()) return new RequestClosedError();
          // The time is over: nobody answered for any coin, which the person may have agreed to.
          const isAgreed =
            wait?.signal.aborted &&
            refusalAfterConfirm({ ...standing, unchecked: outpoints }, standing) === null;
          return isAgreed ? null : new Error(coinOnNetworkCopy.readFailedAfterConfirm, { cause });
        }
      }
      // Both at once: they share the one limit, and a server that is silent uses it up.
      const standing = refusalOfStanding();
      const coins = await readApproved();
      const spent = await standing;
      if (spent) throw spent;
      await assertSigningOwnWallet(signedFor);
      if (!approval.isOpen()) throw new RequestClosedError();
      approval.wait?.over();
      const refusal =
        refusalOfExistingSignatures(tx, plan.signedBefore, keys) ??
        refusalOfAmounts(
          plan,
          outputs.map(({ amount = 0n }) => amount),
          outpoint => coins.get(outpoint)
        );
      if (refusal) throw new Error(refusal);
      // What the person approves here is sent only within this unlock, also when
      // the request came with every signature of ours.
      noteSigning(tx.toPSBT(), signedFor);
      const signingConfig = plan.targets.map(({ position, key }) => ({
        index: position,
        derivationPath: makeDerivationPath[key]({
          network: network.mode,
          accountIndex,
          changeIndex: 0,
          addressIndex: 0,
        }),
      }));
      return { signingConfig, coins };
    },
    [accountIndex, network, segwit, signedFor, taproot]
  );
}
