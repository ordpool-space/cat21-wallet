import { sva } from 'leather-styles/css';

/**
 * The cost line and ledger of every cat21 confirm dialog (FORM-CONCEPT "Cost
 * line", "One right edge", "Three sizes"): one recipe, so the cost line of a
 * mint, a transfer and a bid and the proceeds line of a listing and an accept
 * share their sizes, columns and edges.
 *
 * - `line`, `totalRow`: the line and its first row, the total on the left and
 *   the size on the right edge.
 * - `total`: "You pay …" / "You receive …" (`COST_LINE_LABELS`), body size, medium weight.
 * - `size`: the transaction's size in vB, small and muted.
 * - `toggle`: the "Details" disclosure, small.
 * - `table`, `row`: a grid of a label and an amount column, rows aligned on
 *   their first baseline; a row is a grid-transparent `role="row"` wrapper.
 *   The popup is narrower than 576 px, so the fiat amount stands under the
 *   sats in the same cell (FORM-CONCEPT "Cost line"), not in a column of its
 *   own.
 * - `label`, `value`: body size. A label wraps between words where the column
 *   cannot hold it; a value never breaks and stays right-aligned in tabular
 *   figures.
 * - `amount`: the amount cell, its lines stacked and flush right.
 * - `fiat`: the fiat amount under the sats, small and muted.
 * - `subLabel`, `subValue`: a sub-row that is part of the row above it (the
 *   leftover to the miners under the network fee), small and muted, the label
 *   indented one step.
 * - `wideRow`, `wideLabel`, `wideUnit`, `outpoint`, `link`: "Paid from"
 *   across the columns, small, the label muted; the outpoint (in the identifier face, Fira Code) and
 *   the "Change" link move below as one unit, flush right, when the row cannot
 *   hold them.
 */
export const cat21Ledger = sva({
  slots: [
    'line',
    'totalRow',
    'total',
    'size',
    'toggle',
    'table',
    'row',
    'label',
    'value',
    'amount',
    'fiat',
    'subLabel',
    'subValue',
    'wideRow',
    'wideLabel',
    'wideUnit',
    'outpoint',
    'link',
  ],
  base: {
    line: {
      display: 'flex',
      flexDirection: 'column',
      gap: 'space.02',
    },
    totalRow: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      gap: 'space.03',
    },
    total: {
      textStyle: 'label.02',
    },
    size: {
      textStyle: 'caption.01',
      color: 'ink.text-subdued',
      whiteSpace: 'nowrap',
    },
    toggle: {
      textStyle: 'caption.01',
      textDecoration: 'underline',
      alignSelf: 'flex-start',
      cursor: 'pointer',
    },
    table: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0, 1fr) auto',
      alignItems: 'baseline',
      columnGap: 'space.03',
      rowGap: 'space.01',
    },
    row: {
      display: 'contents',
    },
    label: {
      textStyle: 'body.02',
      color: 'ink.text-subdued',
      overflowWrap: 'anywhere',
    },
    value: {
      textStyle: 'body.02',
      textAlign: 'right',
      whiteSpace: 'nowrap',
      fontVariantNumeric: 'tabular-nums',
    },
    amount: {
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'flex-end',
    },
    fiat: {
      textStyle: 'caption.01',
      color: 'ink.text-subdued',
      whiteSpace: 'nowrap',
      fontVariantNumeric: 'tabular-nums',
    },
    subLabel: {
      textStyle: 'caption.01',
      color: 'ink.text-subdued',
      overflowWrap: 'anywhere',
      paddingLeft: 'space.04',
    },
    subValue: {
      textStyle: 'caption.01',
      color: 'ink.text-subdued',
      textAlign: 'right',
      whiteSpace: 'nowrap',
      fontVariantNumeric: 'tabular-nums',
    },
    wideRow: {
      gridColumn: '1 / -1',
      display: 'flex',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      columnGap: 'space.03',
    },
    wideLabel: {
      textStyle: 'caption.01',
      color: 'ink.text-subdued',
      whiteSpace: 'nowrap',
    },
    wideUnit: {
      display: 'flex',
      gap: 'space.02',
      alignItems: 'baseline',
      marginLeft: 'auto',
      whiteSpace: 'nowrap',
      textStyle: 'caption.01',
    },
    outpoint: {
      fontFamily: "'Fira Code', monospace",
    },
    link: {
      textStyle: 'caption.01',
      textDecoration: 'underline',
      cursor: 'pointer',
    },
  },
});
