import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import * as btc from '@scure/btc-signer';
/* HACK -- Cat21: used only by the upstream validation commented out below.
import BigNumber from 'bignumber.js';
*/
import { changeDustFloor } from 'ordpool-sdk/core';
import * as yup from 'yup';

/* HACK -- Cat21: both served only the upstream code kept below. Upstream:
import { getSizeInfo, isTaprootPayer } from '@leather.io/bitcoin';
*/
import { keyOriginToDerivationPath } from '@leather.io/crypto';
/* HACK -- Cat21: the transaction is read from its bytes (`useOriginalTransaction`). Upstream:
import type { BitcoinTx } from '@leather.io/models';
*/
/* HACK -- Cat21: used only by the upstream input code kept below.
import { emptyUtxos } from '@leather.io/services';
*/
/* HACK -- Cat21: the others served only the upstream code commented out below. Upstream:
import { createMoney, isError, sumMoney } from '@leather.io/utils';
*/
import { isError } from '@leather.io/utils';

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
/* HACK -- Cat21: the outputs are copied as scripts, which need no network.
import { useBitcoinScureLibNetworkConfig } from '@app/store/accounts/blockchain/bitcoin/bitcoin-keychain';
*/
/* HACK -- Cat21: the inputs' keys come from the bump check (use-bump-check.ts).
import { useBitcoinPayerFromInput } from '@app/store/accounts/blockchain/bitcoin/bitcoin-payer';
*/
import { useSignBitcoinTx } from '@app/store/accounts/blockchain/bitcoin/bitcoin.hooks';
import { useCurrentAccountNativeSegwitIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';

// HACK -- Cat21: a fee bump needs clean inputs of the account's own.
import type { BumpInput } from './cat21-bump-guard';
// HACK -- Cat21: the replacement pays its unconfirmed descendants' fees too.
import { evictsUnnamed, replacementDescendantsMessage } from './cat21-rbf-descendants';
/* HACK -- Cat21: the replacement's fee follows Bitcoin Core's rules through the
 * SDK (fractional rates, fees rounded up in sats, the incremental relay fee),
 * extracted so it is unit-tested on its own. */
import {
  type HeldBack,
  type ReplacementQuote,
  checkingInputs,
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
import type { OriginalTransaction } from './original-transaction';
import { useBumpCheck } from './use-bump-check';
import { useOriginalTransaction } from './use-original-transaction';
import {
  replacementDescendantsKey,
  useReplacementDescendants,
} from './use-replacement-descendants';

/* HACK -- Cat21: only the txid is taken from the list; the rest comes from the bytes of the
 * transaction, which hash to it and which this wallet signed. Upstream:
export function useBtcIncreaseFee(btcTx: BitcoinTx) {
*/
export function useBtcIncreaseFee(txid: string) {
  const toast = useToast();
  // HACK -- Cat21: see `onSubmit`.
  const sentFrom = useSentFrom();
  const navigate = useNavigate();
  /* HACK -- Cat21: Upstream:
  const networkMode = useBitcoinScureLibNetworkConfig();
  */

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
  const originalRead = useOriginalTransaction(txid);
  const bumpCheck = useBumpCheck(txid, originalRead, currentBitcoinAddress);
  /* HACK -- Cat21: the original and what it pays, once the wallet stands behind it. */
  const proven = bumpCheck.state.status === 'allowed' ? bumpCheck.state : null;
  /* HACK -- Cat21: the check before signing takes a network read; a dialog
   * closed meanwhile signs nothing. */
  const isOpen = useRef(false);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  /* HACK -- Cat21: the size comes from the bytes. Upstream:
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
  */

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
  function feeRulesOf({ original, originalFeeSats }: NonNullable<typeof proven>) {
    const { inputs, outputs, weight } = original;
    const changeOutputs = outputs.filter(({ address }) => address === currentBitcoinAddress);
    return {
      originalFeeSats,
      originalVsize: Math.ceil(weight / 4),
      replacementVsize: replacementVsize(weight, inputs.length),
      change:
        changeOutputs.length === 1
          ? {
              valueSats: changeOutputs[0].valueSats,
              dustFloorSats: changeDustFloor(currentBitcoinAddress),
            }
          : null,
    };
  }
  const feeRules = proven && feeRulesOf(proven);
  /* HACK -- Cat21: Core evicts the original with every unconfirmed descendant,
   * so the replacement pays their fees too (BIP125 rules 3 and 4,
   * cat21-rbf-descendants.ts). Until they are read, or when they cannot be,
   * the dialog offers no replacement (`descendants.status !== 'known'`). */
  const descendants = useReplacementDescendants(
    txid,
    originalRead.status === 'read' ? originalRead.original.outputs.length : null
  );
  const descendantFeeSats = descendants.status === 'known' ? descendants.feeSats : 0;
  const minimumFeeRate = feeRules && minimumReplacementFeeRate({ ...feeRules, descendantFeeSats });

  /* HACK -- Cat21: the fee in sats the replacement pays at the typed rate, or
   * why it cannot be replaced at it. The dialog shows this answer and the
   * signature pays it (`onSubmit`). */
  function quoteFee(feeRate: string, evictedFeeSats: number = descendantFeeSats): ReplacementQuote {
    if (descendants.status !== 'known') {
      return { feeSats: null, error: replacementDescendantsMessage(descendants) };
    }
    if (!feeRules) return { feeSats: null, error: checkingInputs };
    return quoteReplacementFee(feeRate, {
      ...feeRules,
      descendantFeeSats: evictedFeeSats,
      highestRecommendedRate: feeRates ? feeRates.high.rate : null,
      maxFeeMultiplier: MAX_FEE_RATE_MULTIPLIER,
    });
  }
  /* HACK -- Cat21: `quoteFee` of the last render, for the comparison after the check. */
  const latestQuoteFee = useRef(quoteFee);
  useEffect(() => {
    latestQuoteFee.current = quoteFee;
  });
  const [heldBack, setHeldBack] = useState<HeldBack | null>(null);

  /* HACK -- Cat21: the inputs are the checked ones (`checkBump`), each with its
   * own script and key, the outputs are those of the checked bytes, and the fee is
   * the one the dialog shows. Upstream:
  function generateUnsignedTx(payload: { feeRate: string; tx: BitcoinTx }) {
  */
  function generateUnsignedTx(payload: {
    feeSats: number;
    original: OriginalTransaction;
    originalFeeSats: number;
    inputs: BumpInput[];
  }) {
    /* HACK -- Cat21: preserve nLockTime through RBF per CLAUDE.md HARD RULE #1.
     * If the original tx is a CAT-21 mint (or any locktime-bearing tx) the
     * replacement MUST carry the same locktime value, otherwise the protocol
     * marker is lost and the cat is killed. Default Bitcoin RBF flows construct
     * a new Transaction with lockTime=0; `createLocktimePreservingReplacement`
     * (cat21-rbf-replacement.ts, unit-tested) copies the original's locktime. */
    const newTx = createLocktimePreservingReplacement(payload.original.locktime);
    /* HACK -- Cat21: Upstream:
    const { vout, fee: prevFee } = payload.tx;
    */
    const { outputs } = payload.original;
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
    /* HACK -- Cat21: the last output is the change (`checkBump`); every other one is
     * repeated with its script and amount. Upstream:
    const feeDiff = newFee - prevFee;

    vout.forEach(output => {
      if (output.scriptpubkey_address === currentBitcoinAddress) {
        const outputDiff = output.value - feeDiff;
    */
    const feeDiff = newFee - payload.originalFeeSats;

    outputs.forEach(({ script, valueSats }, position) => {
      if (position === outputs.length - 1) {
        const outputDiff = valueSats - feeDiff;

        if (outputDiff < 0) {
          analytics.track('bitcoin_rbf_fee_increase_error', {
            outputDiff,
          });
          throw new Error('Previous tx inputs cannot cover new fee');
        }

        /* HACK -- Cat21: Upstream:
        newTx.addOutputAddress(currentBitcoinAddress, BigInt(outputDiff), networkMode);
        */
        newTx.addOutput({ script, amount: BigInt(outputDiff) });
        return;
      }
      /* HACK -- Cat21: Upstream:
      newTx.addOutputAddress(output.scriptpubkey_address, BigInt(output.value), networkMode);
      */
      newTx.addOutput({ script, amount: BigInt(valueSats) });
    });

    /* HACK -- Cat21: hard assert that the replacement carries the original
     * locktime through. Per CLAUDE.md HARD RULE #1, losing nLockTime on a
     * CAT-21 mint is the worst class of bug this wallet can ship. If a
     * future refactor breaks the construction above this fires before we
     * sign (`assertReplacementKeepsLocktime`, cat21-rbf-replacement.ts,
     * unit-tested). */
    assertReplacementKeepsLocktime(newTx, payload.original.locktime);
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
      replacedTxid: txid,
      /* HACK -- Cat21: `txid` is the one of the original here. Upstream:
      async onSuccess(txid) {
      */
      async onSuccess(sentTxid) {
        // HACK -- Cat21: what an earlier try for this transaction said is over.
        toast.endKept(txid);
        toast.success('Fee increased successfully');
        void navigate(RouteUrls.Activity);
        analytics.track('increase_fee_transaction', {
          symbol: 'btc',
          txid: sentTxid,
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
        toast.keep({ message: outcomeUnknownText.line, txids: [txid, tx.id], sentFrom: of });
        void navigate(RouteUrls.Home);
      },
      delayTime: 5000,
    });
  }

  /* HACK -- Cat21: the fee shown at the click is the fee signed. `readFeeRate`
   * reads the field after the check; another fee by then signs nothing, and the
   * dialog shows the new one for a new click. The same goes for a transaction the
   * replacement would drop and the dialog did not name. Upstream:
  async function onSubmit(values: { feeRate: string }) {
  */
  async function onSubmit(
    values: { feeRate: string },
    readFeeRate: () => string | undefined
  ): Promise<void> {
    setHeldBack(null);
    // Read at the click, since the wallet may be locked or switched while it is sent.
    const of = sentFrom();
    const shown = quoteFee(values.feeRate);
    if (shown.feeSats === null || descendants.status !== 'known') return;
    try {
      /* HACK -- Cat21: checked afresh right before signing, not only when the
       * dialog opened; a refusal signs nothing. Upstream:
      const { tx, signingConfig } = generateUnsignedTx({ feeRate: values.feeRate, tx: btcTx });
      */
      const checked = await bumpCheck.check();
      if (!isOpen.current) return;
      if (checked.status === 'refused') throw new Error(checked.message);
      const now = latestQuoteFee.current(readFeeRate() ?? '', checked.evicted.feeSats);
      const evictsMore = evictsUnnamed(checked.evicted, descendants);
      if (evictsMore || now.feeSats !== shown.feeSats) {
        setHeldBack(evictsMore ? 'evicts-more' : 'fee-changed');
        // The dialog reads what the replacement evicts again.
        void queryClient.invalidateQueries({ queryKey: [replacementDescendantsKey] });
        return;
      }
      const { tx, signingConfig } = generateUnsignedTx({
        feeSats: shown.feeSats,
        original: checked.original,
        originalFeeSats: checked.originalFeeSats,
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
    /* HACK -- Cat21: Upstream:
    sizeInfo,
    */
    onSubmit,
    validationSchema,
    /* HACK -- Cat21: Upstream:
    recipients,
    */
    /* HACK -- Cat21: the original the replacement is built from; null until the wallet
     * stands behind it. */
    original: proven && proven.original,
    /* HACK -- Cat21: the wallet has no copy of its own, so a server gave the bytes. */
    isReadFromServer: originalRead.status === 'read' && originalRead.source === 'server',
    /* HACK -- Cat21: what the original pays; null until the wallet stands behind it. */
    originalFeeSats: proven && proven.originalFeeSats,
    /* HACK -- Cat21: the lowest rate that replaces the transaction, the form's start value;
     * null until the original is proven. */
    minimumFeeRate,
    /* HACK -- Cat21: the unconfirmed descendants the replacement evicts, or why it is blocked. */
    descendants,
    /* HACK -- Cat21: whether the fee may be raised at all, or why not. */
    bumpCheck: bumpCheck.state,
    /* HACK -- Cat21: the fee for the typed rate, as `onSubmit` signs it. */
    quoteFee,
    /* HACK -- Cat21: why the last Submit signed nothing, when the dialog has something new. */
    heldBack,
  };
}
