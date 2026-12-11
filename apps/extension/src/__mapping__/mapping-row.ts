/**
 * One row of a binding mapping between a foreign source of truth (Bitcoin
 * Core, the WBIP pages, the MCP specification, Chrome Native Messaging, ord's
 * JSON API) and this wallet. The same rows live as tables in the repo's
 * `docs/<area>-mapping.md`; `mapping-doc-sync.spec.ts` fails when doc and code
 * table disagree in a row id or in a row's value, status or ref.
 */
export type MappingStatus =
  /** Our code does what the source prescribes. */
  | 'match'
  /** A deviation the code no longer has; the doc row names the commit that removed it. */
  | 'resolved'
  /** A recorded, maintainer-approved deviation. */
  | 'deliberate'
  /** A deviation the code still has. */
  | 'open'
  /** The row could not be checked against the code; the doc row says what is missing. */
  | 'unverified';

export interface MappingRow {
  /** Row id as in the doc, e.g. `LRPC-16`. */
  id: string;
  /** The decisive value of the row, compared verbatim with the doc's Value column. */
  value: string;
  status: MappingStatus;
  /** Deviation-list id(s) the row resolves, records or leaves open (`B-31`), or `-`. */
  ref: string;
}

/** A mapping doc and its rows, in doc order. */
export interface MappingArea {
  name: string;
  /** Repo-relative path of the binding mapping doc. */
  doc: string;
  rows: readonly MappingRow[];
}
