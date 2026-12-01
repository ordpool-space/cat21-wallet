import { useState } from 'react';

import { COST_LINE_LABELS, LEDGER_LABELS, NBSP, formatSats } from 'ordpool-sdk/core';

import {
  type CostLineModel,
  costLedger,
  costLineTipText,
  formatCostAmount,
} from './cat21-cost-line.model';
import { truncateMiddle } from './cat21-funding-notice.model';
import { Cat21LedgerTable } from './cat21-ledger-table';
import { cat21Ledger } from './cat21-ledger.recipe';

interface Cat21CostLineProps {
  model: CostLineModel;
  /** A sat amount in the person's fiat currency, or null when there is no rate. */
  fiat(sats: number): string | null;
  /** Opens the coin list, from "Change" beside the coin the payment comes from. */
  onChangeCoin(): void;
}

function formatVsize(vsize: number): string {
  return `${formatSats(vsize)}${NBSP}vB`;
}

/**
 * The cost line (FORM-CONCEPT "Cost line"): what the person pays in sats and
 * fiat and the size of the transaction, muted, in one line; behind one
 * "Details" disclosure the ledger table (`Cat21LedgerTable`, `cat21Ledger`):
 * the parts, the change or the leftover to the miners, and last the coin it is
 * paid from with "Change" to open the coin list. The popup is narrower than
 * 576 px, so the table has no vB column and the line above carries the size.
 */
export function Cat21CostLine({ model, fiat, onChangeCoin }: Cat21CostLineProps) {
  const [open, setOpen] = useState(false);
  const ledger = costLedger(model, fiat);
  const styles = cat21Ledger();
  return (
    <div className={styles.line} data-testid="cat21-cost-line">
      <div className={styles.totalRow}>
        <span className={styles.total} data-testid="cat21-cost-you-pay">
          {COST_LINE_LABELS.pay}
          {NBSP}
          {formatCostAmount(model.youPaySats, fiat(model.youPaySats))}
          {model.tip == null ? null : (
            <span title={model.tip.address} data-testid="cat21-cost-tip">
              {costLineTipText(model.tip)}
            </span>
          )}
        </span>
        <span className={styles.size} data-testid="cat21-cost-vsize">
          {formatVsize(model.vsize)}
        </span>
      </div>
      <button
        type="button"
        className={styles.toggle}
        aria-expanded={open}
        aria-label={COST_LINE_LABELS.payDetailsAria}
        onClick={() => setOpen(!open)}
        data-testid="cat21-cost-details-toggle"
      >
        {COST_LINE_LABELS.details}
      </button>
      {open ? (
        <Cat21LedgerTable
          rows={ledger.rows}
          showFiat={ledger.showFiat}
          ariaLabel={COST_LINE_LABELS.payDetailsAria}
          testId="cat21-cost-details"
        >
          <div className={styles.wideRow} role="row" data-testid="cat21-cost-paid-from-row">
            <span className={styles.wideLabel} role="cell" data-testid="cat21-cost-paid-from-label">
              {LEDGER_LABELS.paidFrom}
            </span>
            <span className={styles.wideUnit} role="cell" data-testid="cat21-cost-paid-from-unit">
              <span
                className={styles.outpoint}
                title={`${model.paidFrom.txid}:${model.paidFrom.vout}`}
                data-testid="cat21-cost-paid-from"
              >
                {truncateMiddle(model.paidFrom.txid)}:{model.paidFrom.vout}
              </span>
              <button
                type="button"
                className={styles.link}
                onClick={onChangeCoin}
                data-testid="cat21-cost-change-coin"
              >
                {COST_LINE_LABELS.changeCoin}
              </button>
            </span>
          </div>
        </Cat21LedgerTable>
      ) : null}
    </div>
  );
}
