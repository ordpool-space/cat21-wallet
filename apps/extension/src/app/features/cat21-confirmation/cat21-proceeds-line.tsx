import { useState } from 'react';

import { NBSP } from 'ordpool-sdk/core';

import { type ProceedsLineModel, formatCostAmount, proceedsLedger } from './cat21-cost-line.model';
import { Cat21LedgerTable } from './cat21-ledger-table';
import { cat21Ledger } from './cat21-ledger.recipe';

interface Cat21ProceedsLineProps {
  model: ProceedsLineModel;
  /** A sat amount in the person's fiat currency, or null when there is no rate. */
  fiat(sats: number): string | null;
}

/**
 * The line of a listing or an accept (FORM-CONCEPT "Cost line"): what the
 * person gets, in sats and fiat, and no size, since they pay nothing; behind
 * "Details" the ledger table (`Cat21LedgerTable`, `cat21Ledger`) with the
 * cat's sats, which come back with the price.
 */
export function Cat21ProceedsLine({ model, fiat }: Cat21ProceedsLineProps) {
  const [open, setOpen] = useState(false);
  const ledger = proceedsLedger(model, fiat);
  const styles = cat21Ledger({ fiat: ledger.fiatColumn });
  return (
    <div className={styles.line} data-testid="cat21-proceeds-line">
      <span className={styles.total} data-testid="cat21-proceeds-you-get">
        You get{NBSP}
        {formatCostAmount(model.youGetSats, fiat(model.youGetSats))}
      </span>
      {ledger.rows.length === 0 ? null : (
        <>
          <button
            type="button"
            className={styles.toggle}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            data-testid="cat21-proceeds-details-toggle"
          >
            Details
          </button>
          {open ? (
            <Cat21LedgerTable
              rows={ledger.rows}
              fiatColumn={ledger.fiatColumn}
              ariaLabel="Proceeds details"
              testId="cat21-proceeds-details"
            />
          ) : null}
        </>
      )}
    </div>
  );
}
