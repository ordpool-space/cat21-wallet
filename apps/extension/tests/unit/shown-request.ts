import { bytesToHex } from '@noble/hashes/utils';
import type * as btc from '@scure/btc-signer';
import { RawOldTx } from '@scure/btc-signer/script';

import { getAddressFromOutScript, getPsbtTxInputs, getPsbtTxOutputs } from '@leather.io/bitcoin';

import type { SignedInputContent } from '@app/features/plain-send-coins/plain-send-coins.types';
import type { ParentTransaction } from '@app/features/psbt-signer/parent-transaction';
import {
  type OwnPublicKeys,
  type SigningRequest,
  planPsbtSigning,
} from '@app/features/psbt-signer/psbt-signing-plan';
import type {
  CoinOnNetwork,
  ShownRequest,
  WalletAddresses,
} from '@app/features/psbt-signer/psbt-signing.types';
import { signedAmounts, unsignedPositions } from '@app/features/psbt-signer/signed-amounts';
import { unknownFeeOf } from '@app/features/psbt-signer/unknown-fee';
import { assetsCarried, whatCanChange } from '@app/features/psbt-signer/what-can-change';

import { listTransaction } from './esplora-tx-fetch';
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
  /** Whether the dialog knew every coin; otherwise the fee is not checked. */
  isFeeKnown?: boolean;
}

/**
 * The plan of a mainnet request, what the dialog shows of it with every box ticked, and the coins as
 * a network has them whose transactions carry these very outputs.
 */
export function shownRequest({
  tx,
  keys,
  wallet,
  request = { kind: 'own-inputs' },
  allowed,
  contentOf = () => ({ state: 'plain' }),
  isFeeKnown = true,
}: ShownRequestArgs) {
  const inputs = getPsbtTxInputs(tx);
  const plan = planPsbtSigning(inputs, getPsbtTxOutputs(tx), keys, request, allowed);
  const outputs = getPsbtTxOutputs(tx).map(({ amount = 0n, script }) => ({
    address: script ? addressOnMainnet(script) : null,
    amount,
  }));
  function carriedBy(outpoint: string) {
    return assetsCarried(contentOf(outpoint));
  }
  const amounts = signedAmounts({
    plan,
    inputs,
    outputs,
    wallet,
    addressOf: addressOnMainnet,
    carriedBy,
  });
  const change = whatCanChange({
    psbtHex: '',
    plan,
    outputs: getPsbtTxOutputs(tx).map(({ script }, vout) => ({
      ...outputs[vout],
      script: bytesToHex(script ?? new Uint8Array()),
    })),
    unsigned: amounts.unsigned,
    proven: plan.coins.map(({ isProven }) => isFeeKnown || isProven),
    wallet,
    contentOf,
  });
  const unknownFee = isFeeKnown
    ? null
    : unknownFeeOf({
        psbtHex: '',
        plan,
        networkInputs: plan.coins.map(({ outpoint }, index) => ({
          index,
          outpoint,
          coin: 'unknown',
        })),
        outputAmounts: outputs.map(({ amount }) => amount),
        unsigned: unsignedPositions({ plan, inputs, wallet, addressOf: addressOnMainnet }),
      });
  const shown: ShownRequest = {
    inputs: plan.targets,
    contents: plan.coins.map(({ outpoint }, position) => ({
      position,
      outpoint,
      carries: carriedBy(outpoint),
    })),
    amounts,
    change,
    unknownFee,
    highFee: null,
    fastestRate: null,
    ticked: [
      ...change.assets.map(({ token }) => token),
      ...(unknownFee?.token ? [unknownFee.token] : []),
    ],
  };
  return { plan, shown };
}

/** A transaction with these outputs, as the network gives it for each coin that spends one. */
export function parentWith(outputs: { script: Uint8Array; amount: bigint }[]) {
  const parent: ParentTransaction = {
    version: 2,
    inputs: [
      {
        txid: new Uint8Array(32).fill(0xee),
        index: 0,
        finalScriptSig: new Uint8Array(),
        sequence: 0xffffffff,
      },
    ],
    outputs,
    lockTime: 0,
  };
  const txid = listTransaction(RawOldTx.encode(parent));
  const coins = new Map(
    outputs.map(({ script, amount }, vout): [string, CoinOnNetwork] => [
      `${txid}:${vout}`,
      { state: 'found', script, value: amount, parent },
    ])
  );
  return { txid, coins };
}
