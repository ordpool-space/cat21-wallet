import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import * as btc from '@scure/btc-signer';
/* HACK -- Cat21: used only by the upstream validation commented out below.
import BigNumber from 'bignumber.js';
*/
import { changeDustFloor } from 'ordpool-sdk/core';
import * as yup from 'yup';

/* HACK -- Cat21: `isTaprootPayer` served only the upstream input code kept below. Upstream:
import { getSizeInfo, isTaprootPayer } from '@leather.io/bitcoin';
*/
import { getSizeInfo } from '@leather.io/bitcoin';
import { keyOriginToDerivationPath } from '@leather.io/crypto';
import type { BitcoinTx } from '@leather.io/models';
/* HACK -- Cat21: used only by the upstream input code kept below.
import { emptyUtxos } from '@leather.io/services';
*/
/* HACK -- Cat21: `sumMoney` served only the balance check commented out below. Upstream:
import { createMoney, isError, sumMoney } from '@leather.io/utils';
*/
import { createMoney, isError } from '@leather.io/utils';

import { isOutcomeUnknown, outcomeUnknownText } from '@shared/cat21/outcome-unknown';
import type { BitcoinInputSigningConfig } from '@shared/crypto/bitcoin/signer-config';
import { RouteUrls } from '@shared/route-urls';
import { analytics } from '@shared/utils/analytics';

import { queryClient } from '@app/common/persistence';
import { MAX_FEE_RATE_MULTIPLIER } from '@app/components/bitcoin-custom-fee/hooks/use-bitcoin-custom-fee';
import { useToast } from '@app/features/toasts/use-toast';
/* HACK -- Cat21: served only the balance check commented out below.
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { useBitcoinFeeRates } from '@app/query/bitcoin/fees/bitcoin-fee-rates.hooks';
import { useBitcoinBroadcastTransaction } from '@app/query/bitcoin/transaction/use-bitcoin-broadcast-transaction';
import { useCurrentNativeSegwitUtxos } from '@app/query/bitcoin/utxos/utxos.hooks';
import { useSentFrom } from '@app/routes/hooks/use-send-result';
import { useBitcoinScureLibNetworkConfig } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
/* HACK -- Cat21: the inputs' keys come from the bump check (use-bump-check.ts).
import { useBitcoinPayerFromInput } from '@app/store/accounts/blockchain/bitcoin/bitcoin-payer';
*/
import { useSignBitcoinTx } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';
import { useCurrentAccountNativeSegwitIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';

// HACK -- Cat21: a fee bump needs clean inputs of the account's own.
import type { BumpInput } from './cat21-bump-guard';
// HACK -- Cat21: the replacement pays its unconfirmed descendants' fees too.
import { replacementDescendantsMessage } from './cat21-rbf-descendants';
/* HACK -- Cat21: the replacement's fee follows Bitcoin Core's rules through the
 * SDK (fractional rates, fees rounded up in sats, the incremental relay fee),
 * extracted so it is unit-tested on its own. */
import {
  type ReplacementQuote,
  minimumReplacementFeeRate,
  quoteReplacementFee,
  replacementVsize,
} from './cat21-rbf-fee';
/* HACK -- Cat21: the RBF locktime + sequence invariants (WAL HARD RULE #1),
 * extracted so they are unit-tested on their own. */
import {
  assertReplacementKeepsLocktime,
  createLocktimePreservingReplacement,
  replacementInputSequence,
} from './cat21-rbf-replacement';
import { useBumpCheck } from './use-bump-check';
import {
  replacementDescendantsKey,
  useReplacementDescendants,
} from './use-replacement-descendants';

export function useBtcIncreaseFee(btcTx: BitcoinTx) {
  const toast = useToast();
  // HACK -- Cat21: see `onSubmit`.
  const sentFrom = useSentFrom();
  const navigate = useNavigate();
  const networkMode = useBitcoinScureLibNetworkConfig();

  const indexZeroPayer = useCurrentAccountNativeSegwitIndexZeroPayer();
  const currentBitcoinAddress = indexZeroPayer.address;
  /* HACK -- Cat21: no input falls back to the 0/0 key. Upstream:
  const publicKey = indexZeroPayer.publicKey;
  const zeroIndexDerivationPath = keyOriginToDerivationPath(indexZeroPayer.keyOrigin);
  const { utxos, refetchUtxos } = useCurrentNativeSegwitUtxos();
  */
  const { refetchUtxos } = useCurrentNativeSegwitUtxos();
  const signTransaction = useSignBitcoinTx();
  const { broadcastTx, isBroadcasting } = useBitcoinBroadcastTransaction();
  /* HACK -- Cat21: Upstream:
  const getPayerForOwnedUtxo = useBitcoinPayerFromInput();
  */
  const bumpCheck = useBumpCheck(btcTx, currentBitcoinAddress);
  /* HACK -- Cat21: the check before signing takes a network read; a dialog
   * closed meanwhile signs nothing. */
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  const recipients = btcTx.vout.map(output => ({
    amount: createMoney(output.value, 'BTC'),
    address: output.scriptpubkey_address,
  }));

  const sizeInfo = getSizeInfo({
    utxos: btcTx.vin.map(vin => ({
      txid: vin.txid,
      address: vin.prevout.scriptpubkey_address,
      value: vin.prevout.value,
    })),
    recipients,
    isSendMax: false,
  });

  /* HACK -- Cat21: the replacement adds no inputs, so its fee increase is paid
   * from its own change output (`replacementChange` below), not from the
   * account balance. Upstream:
  const { btc: balance } = useCurrentBtcBalanceWithFallback();
  const rbfAvailableBalance = sumMoney([balance.availableBalance, balance.outboundBalance]);
  */

  const { data: feeRates } = useBitcoinFeeRates();
  /* HACK -- Cat21: the size the replacement fee is computed for (the original's
   * real vsize plus room for longer signatures), the change output the fee
   * increase comes out of (exactly one output to this address, or none
   * usable), and the lowest rate that replaces it (cat21-rbf-fee.ts). */
  const originalVsize = Math.ceil(btcTx.weight / 4);
  const feeVsize = replacementVsize(btcTx.weight, btcTx.vin.length);
  const changeOutputs = btcTx.vout.filter(
    output => output.scriptpubkey_address === currentBitcoinAddress
  );
  const replacementChange =
    changeOutputs.length === 1
      ? { valueSats: changeOutputs[0].value, dustFloorSats: changeDustFloor(currentBitcoinAddress) }
      : null;
  /* HACK -- Cat21: Core evicts the original with every unconfirmed descendant,
   * so the replacement pays their fees too (BIP125 rules 3 and 4,
   * cat21-rbf-descendants.ts). Until they are read, or when they cannot be,
   * the dialog offers no replacement (`descendants.status !== 'known'`). */
  const descendants = useReplacementDescendants(btcTx.txid, btcTx.vout.length);
  const descendantFeeSats = descendants.status === 'known' ? descendants.feeSats : 0;
  const minimumFeeRate = minimumReplacementFeeRate({
    originalFeeSats: btcTx.fee,
    descendantFeeSats,
    originalVsize,
    replacementVsize: feeVsize,
  });

  /* HACK -- Cat21: the fee in sats the replacement pays at the typed rate, or
   * why it cannot be replaced at it. The dialog shows this answer and the
   * signature pays it (`onSubmit`). */
  function quoteFee(feeRate: string, evictedFeeSats: number = descendantFeeSats): ReplacementQuote {
    if (descendants.status !== 'known') {
      return { feeSats: null, error: replacementDescendantsMessage(descendants) };
    }
    return quoteReplacementFee(feeRate, {
      originalFeeSats: btcTx.fee,
      descendantFeeSats: evictedFeeSats,
      originalVsize,
      replacementVsize: feeVsize,
      highestRecommendedRate: feeRates ? feeRates.high.rate : null,
      maxFeeMultiplier: MAX_FEE_RATE_MULTIPLIER,
      change: replacementChange,
    });
  }
  /* HACK -- Cat21: `quoteFee` of the last render, for the comparison after the check. */
  const latestQuoteFee = useRef(quoteFee);
  useEffect(() => {
    latestQuoteFee.current = quoteFee;
  });
  const [hasFeeChanged, setHasFeeChanged] = useState(false);

  /* HACK -- Cat21: the inputs are the checked ones (`checkBump`), each with its
   * own script and key, and the fee is the one the dialog shows. Upstream:
  function generateUnsignedTx(payload: { feeRate: string; tx: BitcoinTx }) {
  */
  function generateUnsignedTx(payload: { feeSats: number; tx: BitcoinTx; inputs: BumpInput[] }) {
    /* HACK -- Cat21: preserve nLockTime through RBF per CLAUDE.md HARD RULE #1.
     * If the original tx is a CAT-21 mint (or any locktime-bearing tx) the
     * replacement MUST carry the same locktime value, otherwise the protocol
     * marker is lost and the cat is killed. Default Bitcoin RBF flows construct
     * a new Transaction with lockTime=0; `createLocktimePreservingReplacement`
     * (cat21-rbf-replacement.ts, unit-tested) copies the original's locktime. */
    const newTx = createLocktimePreservingReplacement(payload.tx.locktime);
    const { vout, fee: prevFee } = payload.tx;
    const signingConfig: BitcoinInputSigningConfig[] = [];

    /* HACK -- Cat21: Upstream:
    const p2wpkh = btc.p2wpkh(publicKey, networkMode);
    const rbfAvailableUtxos = [
      ...(utxos ?? emptyUtxos).available,
      ...(utxos ?? emptyUtxos).outbound,
    ];
    const utxoMap = new Map(rbfAvailableUtxos.map(utxo => [`${utxo.txid}:${utxo.vout}`, utxo]));

    vin.forEach(input => {
      const ownedUtxo = utxoMap.get(`${input.txid}:${input.vout}`);
      const payer = ownedUtxo ? getPayerForOwnedUtxo(ownedUtxo) : null;

      const tapInternalKey = isTaprootPayer(payer)
        ? { tapInternalKey: payer.payment.tapInternalKey }
        : {};
    */
    payload.inputs.forEach(input => {
      /* HACK -- Cat21: every replacement input takes sequence 0xfffffffd
       * (`replacementInputSequence`, cat21-rbf-replacement.ts, unit-tested):
       * it signals RBF, carries the BIP68 disable flag so no relative lock
       * holds the replacement back, and stays below 0xffffffff so the
       * transaction's nLockTime (21 on a CAT-21 mint) is enforced. */
      const replacementSequence = replacementInputSequence();

      newTx.addInput({
        txid: input.txid,
        index: input.vout,
        sequence: replacementSequence,
        witnessUtxo: {
          // script = 0014 + pubKeyHash
          /* HACK -- Cat21: Upstream:
          script: payer ? payer.payment.script : p2wpkh.script,
          amount: ownedUtxo ? BigInt(ownedUtxo.value) : BigInt(input.prevout.value),
          */
          script: input.script,
          amount: BigInt(input.valueSats),
        },
      });

      signingConfig.push({
        index: newTx.inputsLength - 1,
        /* HACK -- Cat21: Upstream:
        derivationPath: payer
          ? keyOriginToDerivationPath(payer.keyOrigin)
          : zeroIndexDerivationPath,
        */
        derivationPath: keyOriginToDerivationPath(input.keyOrigin),
      });
    });

    /* HACK -- Cat21: Upstream:
    const newFee = Math.ceil(sizeInfo.txVBytes * Number(payload.feeRate));
    */
    const newFee = payload.feeSats;
    const feeDiff = newFee - prevFee;

    vout.forEach(output => {
      if (output.scriptpubkey_address === currentBitcoinAddress) {
        const outputDiff = output.value - feeDiff;

        if (outputDiff < 0) {
          analytics.track('bitcoin_rbf_fee_increase_error', {
            outputDiff,
          });
          throw new Error('Previous tx inputs cannot cover new fee');
        }

        newTx.addOutputAddress(currentBitcoinAddress, BigInt(outputDiff), networkMode);
        return;
      }
      newTx.addOutputAddress(output.scriptpubkey_address, BigInt(output.value), networkMode);
    });

    /* HACK -- Cat21: hard assert that the replacement carries the original
     * locktime through. Per CLAUDE.md HARD RULE #1, losing nLockTime on a
     * CAT-21 mint is the worst class of bug this wallet can ship. If a
     * future refactor breaks the construction above this fires before we
     * sign (`assertReplacementKeepsLocktime`, cat21-rbf-replacement.ts,
     * unit-tested). */
    assertReplacementKeepsLocktime(newTx, payload.tx.locktime);
    /* HACK -- Cat21: what the inputs leave over is exactly the fee shown. */
    if (newTx.fee !== BigInt(payload.feeSats)) {
      throw new Error('The fee of the replacement is not the fee shown. Nothing was signed.');
    }

    return { tx: newTx, signingConfig };
  }

  /* HACK -- Cat21: `of` names what it is sent from. Upstream:
  async function initiateTransaction(
    unsignedTx: btc.Transaction,
    signingConfig: BitcoinInputSigningConfig[]
  ) {
  */
  async function initiateTransaction(
    unsignedTx: btc.Transaction,
    signingConfig: BitcoinInputSigningConfig[],
    of: string
  ) {
    const tx = await signTransaction(unsignedTx.toPSBT(), signingConfig);
    tx.finalize();
    await broadcastTx({
      tx: tx.hex,
      // HACK -- Cat21: it takes the place of the transaction whose coins it spends.
      replacedTxid: btcTx.txid,
      async onSuccess(txid) {
        // HACK -- Cat21: what an earlier try for this transaction said is over.
        toast.endKept(btcTx.txid);
        toast.success('Fee increased successfully');
        void navigate(RouteUrls.Activity);
        analytics.track('increase_fee_transaction', {
          symbol: 'btc',
          txid,
        });
        await refetchUtxos();
        void queryClient.invalidateQueries({ queryKey: ['btc-txs-by-address'] });
      },
      /* HACK -- Cat21: a transaction that may be out is no error, and is told until the
       * person closes it. Upstream:
      onError,
      */
      onError(error) {
        if (!isOutcomeUnknown(error)) return onError(error);
        const txids = [btcTx.txid, tx.id];
        toast.keep({ message: outcomeUnknownText.line, txids, sentFrom: of });
        void navigate(RouteUrls.Home);
      },
      delayTime: 5000,
    });
  }

  /* HACK -- Cat21: the fee shown at the click is the fee signed. `readFeeRate`
   * reads the field after the check; another fee by then signs nothing, and the
   * dialog shows the new one for a new click. Upstream:
  async function onSubmit(values: { feeRate: string }) {
  */
  async function onSubmit(
    values: { feeRate: string },
    readFeeRate: () => string | undefined
  ): Promise<void> {
    // Read at the click, since the wallet may be locked or switched while it is sent.
    const of = sentFrom();
    setHasFeeChanged(false);
    const shown = quoteFee(values.feeRate);
    if (shown.feeSats === null) return;
    try {
      /* HACK -- Cat21: checked afresh right before signing, not only when the
       * dialog opened; a refusal signs nothing. Upstream:
      const { tx, signingConfig } = generateUnsignedTx({ feeRate: values.feeRate, tx: btcTx });
      */
      const checked = await bumpCheck.check();
      if (!isOpen.current) return;
      if (checked.status === 'refused') throw new Error(checked.message);
      const now = latestQuoteFee.current(readFeeRate() ?? '', checked.descendantFeeSats);
      if (now.feeSats !== shown.feeSats) {
        setHasFeeChanged(true);
        // The dialog reads what the replacement evicts again.
        void queryClient.invalidateQueries({ queryKey: [replacementDescendantsKey] });
        return;
      }
      const { tx, signingConfig } = generateUnsignedTx({
        feeSats: shown.feeSats,
        tx: btcTx,
        inputs: checked.inputs,
      });
      await initiateTransaction(tx, signingConfig, of);
    } catch (e) {
      onError(e);
    }
  }

  function onError(error: unknown) {
    const message = isError(error) ? error.message : 'Unknown error';
    toast.error(message);
    void navigate(RouteUrls.Home);
  }

  /* HACK -- Cat21: one test in sats of the fee the replacement pays, through
   * the SDK's replacement rules (cat21-rbf-fee.ts). Upstream accepted whole
   * rates only, checked only "more than the previous fee" and compared the
   * RATE against fee and balance amounts in sats:
    const validationSchema = yup.object({
      feeRate: yup
        .number()
        .integer('Fee must be a whole number')
        .required('Fee is required')
        .test({
          message: 'Fee rate cannot be less or equal to previous',
          test(value) {
            const bnValue = new BigNumber(value);
            const prevFee = new BigNumber(btcTx.fee);

            return prevFee.isLessThan(bnValue.multipliedBy(sizeInfo.txVBytes));
          },
        })
        .test({
          message: 'Fee is too high',
          test(value) {
            const bnValue = new BigNumber(value);

            const highestFeeRate =
              (feeRates?.high.rate ?? 10) * sizeInfo.txVBytes * MAX_FEE_RATE_MULTIPLIER;

            // check if fee is higher than 50 times the highest fee
            if (feeRates && bnValue.isGreaterThan(highestFeeRate)) {
              return false;
            }

            // check if fee is higher than the available balance
            return bnValue.isLessThanOrEqualTo(rbfAvailableBalance.amount);
          },
        }),
    });
  */
  const validationSchema = yup.object({
    feeRate: yup.string().test({
      test(value, context) {
        const { error } = quoteFee(value ?? '');
        return error === null ? true : context.createError({ message: error });
      },
    }),
  });

  return {
    generateTx: generateUnsignedTx,
    initiateTransaction,
    isBroadcasting,
    sizeInfo,
    onSubmit,
    validationSchema,
    recipients,
    /* HACK -- Cat21: the lowest rate that replaces the transaction, the form's start value. */
    minimumFeeRate,
    /* HACK -- Cat21: the unconfirmed descendants the replacement evicts, or why it is blocked. */
    descendants,
    /* HACK -- Cat21: whether the fee may be raised at all, or why not. */
    bumpCheck: bumpCheck.state,
    /* HACK -- Cat21: the fee for the typed rate, as `onSubmit` signs it. */
    quoteFee,
    /* HACK -- Cat21: the last Submit signed nothing, because the fee changed during its check. */
    hasFeeChanged,
  };
}
