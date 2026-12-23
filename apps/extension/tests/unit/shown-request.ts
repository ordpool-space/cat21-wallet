import type * as btc from '@scure/btc-signer';

import { getAddressFromOutScript, getPsbtTxInputs, getPsbtTxOutputs } from '@leather.io/bitcoin';

import type { SignedInputContent } from '@app/features/plain-send-coins/plain-send-coins.types';
import {
  type OwnPublicKeys,
  type SigningRequest,
  planPsbtSigning,
} from '@app/features/psbt-signer/psbt-signing-plan';
import type {
  ApprovedCoin,
  ShownRequest,
  WalletAddresses,
} from '@app/features/psbt-signer/psbt-signing.types';
import { signedAmounts } from '@app/features/psbt-signer/signed-amounts';
import { assetsCarried, whatCanChange } from '@app/features/psbt-signer/what-can-change';

import { networkOf } from './psbt-signing-wallet';

export function addressOnMainnet(script: Uint8Array): string | null {
  return getAddressFromOutScript(script, networkOf('mainnet'));
}

interface ShownRequestArgs {
  tx: btc.Transaction;
  keys: OwnPublicKeys;
  wallet: WalletAddresses;
  request?: SigningRequest;
  allowed?: number[];
  contentOf?(outpoint: string): SignedInputContent;
  /** Positions of the inputs whose amount only the request says. */
  unknownAmounts?: number[];
}

/** The plan of a mainnet request and what the dialog shows of it, every coin known. */
export function shownRequest({
  tx,
  keys,
  wallet,
  request = { kind: 'own-inputs' },
  allowed,
  contentOf = () => ({ state: 'plain' }),
  unknownAmounts = [],
}: ShownRequestArgs) {
  const plan = planPsbtSigning(getPsbtTxInputs(tx), tx.outputsLength, keys, request, allowed);
  const outputs = getPsbtTxOutputs(tx).map(({ amount = 0n, script }) => ({
    address: script ? addressOnMainnet(script) : null,
    amount,
  }));
  function isAmountKnown(position: number) {
    return !unknownAmounts.includes(position);
  }
  const shown: ShownRequest = {
    inputs: plan.targets,
    contents: plan.coins.map(({ outpoint }, position) => ({ position, outpoint })),
    amounts: signedAmounts({
      plan,
      outputs,
      wallet,
      addressOf: addressOnMainnet,
      carriedBy: outpoint => assetsCarried(contentOf(outpoint)),
      isAmountKnown,
    }),
    change: whatCanChange({
      psbtHex: '',
      plan,
      outputs,
      ownAddresses: wallet.home,
      contentOf,
      isAmountKnown,
      formatAmount: amount => `${amount} sats`,
    }),
  };
  const coins = plan.coins.map(
    ({ outpoint }, position): ApprovedCoin => ({
      outpoint,
      shown: isAmountKnown(position) ? 'found' : 'not-found',
    })
  );
  return { plan, coins, shown };
}
