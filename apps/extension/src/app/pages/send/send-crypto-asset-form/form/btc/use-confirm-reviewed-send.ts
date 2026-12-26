import { btcToSat, createMoney } from '@leather.io/utils';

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

import {
  type ConfirmationRouteBtcArgs,
  useSendFormNavigate,
} from '../../hooks/use-send-form-navigate';
import { useBtcSendTransaction } from './use-btc-send-transaction';

/**
 * The button of the review page. The page holds the signed transaction; its fee
 * is valid for the age fee rates may have. After that the send is calculated
 * again at the click: the same transaction goes out, another one takes its
 * place on the page and waits for its own click. Where it cannot be calculated
 * here, the fee page opens in its place and says why.
 */
export function useConfirmReviewedSend(
  reviewed: ConfirmationRouteBtcArgs,
  send: () => Promise<void>,
  /** Whether all of the page was in the window (`useSeen`). */
  isSeen: boolean
) {
  const { values, isSendingMax, feeRate, choice, calculatedAt } = reviewed;
  const { spendable: utxos, status } = usePlainSendCoins();
  const { whenWallet } = useWalletType();
  const nav = useSendFormNavigate();
  const { run } = useRunOnce();
  // Keeps the rates of an open page current.
  useCurrentFeeRates({ enabled: true });
  const { peek } = useFeeRatesAtClick();
  const { buildAt, sign } = useBtcSendTransaction({
    recipient: values.recipient,
    amount: createMoney(btcToSat(values.amount).toNumber(), 'BTC'),
    isSendingMax,
    utxos,
  });

  function toFeePage() {
    void nav.toChooseTransactionFee(isSendingMax, utxos, values, true);
  }

  async function confirm() {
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
    const { tx } = next;
    void nav.toConfirmAndSignBtcTransaction({
      ...reviewed,
      tx: await sign(tx),
      unsignedTx: tx.hex,
      fee: tx.fee,
      droppedChange: tx.droppedChange,
      feeRate: rate,
      calculatedAt: Date.now(),
      change,
    });
  }

  return {
    confirm: () => run(confirm),
    /** The fee page for the same recipient and amount, in place of this one. */
    startAgain: toFeePage,
    // The page opens under the pointer that chose the fee. Its second starts once all of it was seen.
    ...useDeliberatePress(isSeen ? reviewed.tx : null),
  };
}
