import type { ReactNode } from 'react';

import type { LedgerRow } from './cat21-cost-line.model';
import { cat21Ledger } from './cat21-ledger.recipe';

interface Cat21LedgerTableProps {
  rows: LedgerRow[];
  showFiat: boolean;
  /** What a screen reader announces for the table. */
  ariaLabel: string;
  testId: string;
  /** Rows across the columns after the amounts, such as "Paid from". */
  children?: ReactNode;
}

/**
 * The table behind "Details" (`cat21Ledger`): each row a label and its
 * amount, the sats and, with a price, the fiat value under them, as table,
 * row and cell roles; a sub-row (the leftover under the network fee) small,
 * muted and indented. The sat and fiat lines carry `data-ledger-value` ("sat"
 * or "fiat") for the alignment checks.
 */
export function Cat21LedgerTable({
  rows,
  showFiat,
  ariaLabel,
  testId,
  children,
}: Cat21LedgerTableProps) {
  const styles = cat21Ledger();
  return (
    <div className={styles.table} role="table" aria-label={ariaLabel} data-testid={testId}>
      {rows.map(row => {
        const labelClass = row.sub ? styles.subLabel : styles.label;
        const valueClass = row.sub ? styles.subValue : styles.value;
        return (
          <div key={row.testId} className={styles.row} role="row">
            <span
              className={labelClass}
              role="cell"
              title={row.title}
              data-testid={`${row.testId}-label`}
            >
              {row.label}
            </span>
            <span className={styles.amount} role="cell">
              <span className={valueClass} data-ledger-value="sat" data-testid={row.testId}>
                {row.sat}
              </span>
              {showFiat ? (
                <span
                  className={styles.fiat}
                  data-ledger-value="fiat"
                  data-testid={`${row.testId}-fiat`}
                >
                  {row.fiat}
                </span>
              ) : null}
            </span>
          </div>
        );
      })}
      {children}
    </div>
  );
}
