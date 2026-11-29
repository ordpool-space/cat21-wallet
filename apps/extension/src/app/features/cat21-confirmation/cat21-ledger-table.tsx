import type { ReactNode } from 'react';

import type { LedgerRow } from './cat21-cost-line.model';
import { cat21Ledger } from './cat21-ledger.recipe';

interface Cat21LedgerTableProps {
  rows: LedgerRow[];
  fiatColumn: boolean;
  /** What a screen reader announces for the table. */
  ariaLabel: string;
  testId: string;
  /** Rows across the columns after the amounts, such as "Paid from". */
  children?: ReactNode;
}

/**
 * The table behind "Details" (`cat21Ledger`): each row a label, its sats and,
 * with a price, its fiat value, as table, row and cell roles. Value cells
 * carry `data-ledger-value` ("sat" or "fiat") for the alignment checks.
 */
export function Cat21LedgerTable({
  rows,
  fiatColumn,
  ariaLabel,
  testId,
  children,
}: Cat21LedgerTableProps) {
  const styles = cat21Ledger({ fiat: fiatColumn });
  return (
    <div className={styles.table} role="table" aria-label={ariaLabel} data-testid={testId}>
      {rows.map(row => (
        <div key={row.testId} className={styles.row} role="row">
          <span
            className={styles.label}
            role="cell"
            title={row.title}
            data-testid={`${row.testId}-label`}
          >
            {row.label}
          </span>
          <span
            className={styles.value}
            role="cell"
            data-ledger-value="sat"
            data-testid={row.testId}
          >
            {row.sat}
          </span>
          {fiatColumn ? (
            <span
              className={styles.value}
              role="cell"
              data-ledger-value="fiat"
              data-testid={`${row.testId}-fiat`}
            >
              {row.fiat}
            </span>
          ) : null}
        </div>
      ))}
      {children}
    </div>
  );
}
