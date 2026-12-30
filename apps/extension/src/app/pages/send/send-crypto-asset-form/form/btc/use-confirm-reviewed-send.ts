import { bytesToHex } from '@noble/hashes/utils';

import { btcToSat, createMoney } from '@leather.io/utils';

import { ownerChange } from '@shared/cat21/signed-for';

import { useMadeFor } from '@app/common/made-for';
import { useWalletType } from '@app/common/use-wallet-type';
import { usePlainSendCoins } from '@app/features/plain-send-coins/use-plain-send-coins';
import { useRunOnce } from '@app/features/psbt-signer/hooks/use-run-once';
import { rateOfChoice } from '@app/features/shown-fee/fee-choice';
import { approvalStep, buildTransaction } from '@app/features/shown-fee/shown-transaction';
import { useDeliberatePress } from '@app/features/shown-fee/use-deliberate-press';
import {
  isCurrent,
  useCurrentFeeRates,
  useFeeRatesAtClick,
} from '@app/query/bitcoin/fees/current-fee-rates';
import { useWhileUnderWay } from '@app/routes/paid-payments';

import { type ReviewedSend, useSendFormNavigate } from '../../hooks/use-send-form-navigate';
import { useBtcSendTransaction } from './use-btc-send-transaction';

/**
 * The button of the review page. The page holds the signed transaction; its fee
 * is valid for the age fee rates may have. After that the send is calculated
 * again at the click: the same transaction goes out, another one takes its
 * place on the page and waits for its own click. Where it cannot be calculated
 * here, the fee page opens in its place and says why. For another account or network than
 * the one it was made for, it is neither sent nor calculated again.
 */
export function useConfirmReviewedSend(
  reviewed: ReviewedSend,
  send: () => Promise<void>,
  /** Whether all of the page was in the window (`useSeen`). */
  isSeen: boolean
) {
  const { values, isSendingMax, feeRate, choice, calculatedAt } = reviewed;
  const { spendable: utxos, status } = usePlainSendCoins();
  const { whenWallet } = useWalletType();
  const nav = useSendFormNavigate();
  const { run } = useRunOnce();
  const whileUnderWay = useWhileUnderWay(reviewed.tx);
  const otherOwner = ownerChange(reviewed.madeFor, useMadeFor());
  // Keeps the rates of an open page current.
  useCurrentFeeRates({ enabled: true });
  const { peek } = useFeeRatesAtClick();
  const { buildAt, sign, notSigned, closeNotSigned } = useBtcSendTransaction({
    recipient: values.recipient,
    amount: createMoney(btcToSat(values.amount).toNumber(), 'BTC'),
    isSendingMax,
    utxos,
  });

  function toFeePage() {
    void nav.toChooseTransactionFee(isSendingMax, utxos, values, true);
  }

  async function confirm() {
    closeNotSigned();
    if (otherOwner) return;
    if (isCurrent(calculatedAt)) return send();

    const rates = peek();
    const rate = rates && rateOfChoice(choice, rates);
    if (rate == null || status !== 'ready') return toFeePage();
    const approval = approvalStep({
      shown: { kind: 'built', tx: { hex: reviewed.unsignedTx } },
      shownRate: feeRate,
      rate,
      isValid: false,
      buildAt: atRate => buildTransaction(() => buildAt(atRate)),
    });
    if (approval.step === 'sign') return send();

    const { next, change } = approval;
    // A hardware device signs on the routes of the fee page.
    const signsHere = whenWallet({ ledger: false, software: true });
    if (next.kind !== 'built' || !signsHere) return toFeePage();
    const signed = await sign(next.tx);
    if (signed === null) return;
    void nav.toConfirmAndSignBtcTransaction({
      ...reviewed,
      tx: signed,
      unsignedTx: next.tx.hex,
      psbt: bytesToHex(next.tx.psbt),
      fee: next.tx.fee,
      droppedChange: next.tx.droppedChange,
      feeRate: rate,
      calculatedAt: Date.now(),
      change,
    });
  }

  return {
    confirm: () => run(() => whileUnderWay(confirm)),
    /** Why the last try signed nothing. */
    notSigned,
    closeNotSigned,
    /** What changed since the send was made, null while it is still for this account and network. */
    change: otherOwner,
    /** The fee page for the same recipient and amount in place of this one, or a new send. */
    startAgain: () => (otherOwner ? void nav.toNewSend(isSendingMax, values) : toFeePage()),
    // The page opens under the pointer that chose the fee. Its second starts once all of it was seen.
    ...useDeliberatePress(isSeen ? reviewed.tx : null),
  };
}
