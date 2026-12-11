import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { CAT21_WALLET_MAPPING } from './cat21-wallet-mapping';
import type { MappingRow, MappingStatus } from './mapping-row';

/**
 * Keeps the repo's `docs/<area>-mapping.md` and the code table
 * `CAT21_WALLET_MAPPING` in step. A doc row is a table line whose first cell is
 * a row id (`LRPC-16`, `LRPC-16b`); the table's header row names its columns,
 * and the columns ID, Value, Status and Ref must equal the code table's row,
 * in doc order. A literal pipe inside a cell is written `\|`.
 */
const REPO_ROOT = join(fileURLToPath(import.meta.url), '../../../../..');
const ROW_ID = /^[A-Z][A-Z0-9]*-\d+[a-z]?$/;
const STATUSES: readonly MappingStatus[] = [
  'match',
  'resolved',
  'deliberate',
  'open',
  'unverified',
];

function isMappingStatus(value: string): value is MappingStatus {
  return STATUSES.some(status => status === value);
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map(cell => cell.trim().replace(/\\\|/g, '|'));
}

function stripTicks(cell: string): string {
  return cell.replace(/^`(.*)`$/, '$1');
}

function readDocRows(doc: string): MappingRow[] {
  const rows: MappingRow[] = [];
  let header: string[] | null = null;
  for (const line of readFileSync(join(REPO_ROOT, doc), 'utf8').split('\n')) {
    if (!line.startsWith('|')) {
      header = null;
      continue;
    }
    const cells = splitRow(line);
    if (cells[0] === 'ID') {
      header = cells;
      continue;
    }
    if (header === null || !ROW_ID.test(cells[0])) continue;
    if (cells.length !== header.length) {
      throw new Error(
        `${doc}: row ${cells[0]} has ${cells.length} cells, the header ${header.length}`
      );
    }
    const columns = header;
    function cell(name: string): string {
      const index = columns.indexOf(name);
      if (index < 0) throw new Error(`${doc}: the table of row ${cells[0]} has no ${name} column`);
      return cells[index];
    }
    const status = cell('Status');
    if (!isMappingStatus(status)) throw new Error(`${doc}: row ${cells[0]} has status ${status}`);
    rows.push({ id: cells[0], value: stripTicks(cell('Value')), status, ref: cell('Ref') });
  }
  return rows;
}

describe('mapping docs and the code table are in sync', () => {
  it('the table names every binding mapping doc in docs/', () => {
    const docs = readdirSync(join(REPO_ROOT, 'docs'))
      .filter(file => file.endsWith('-mapping.md'))
      .map(file => `docs/${file}`)
      .sort();
    expect(CAT21_WALLET_MAPPING.map(area => area.doc).sort()).toEqual(docs);
  });

  for (const area of CAT21_WALLET_MAPPING) {
    describe(area.name, () => {
      const docRows = readDocRows(area.doc);

      it('the doc has rows', () => {
        expect(docRows.length).toBeGreaterThan(0);
      });

      it('every doc row is in the code table and every code table row is in the doc', () => {
        const docIds = docRows.map(row => row.id);
        const tableIds = area.rows.map(row => row.id);
        expect({
          missingFromTable: docIds.filter(id => !tableIds.includes(id)),
          missingFromDoc: tableIds.filter(id => !docIds.includes(id)),
        }).toEqual({ missingFromTable: [], missingFromDoc: [] });
      });

      it('the doc rows equal the code table, value, status and ref included, in doc order', () => {
        expect(docRows).toEqual([...area.rows]);
      });

      it('row ids are unique in the doc', () => {
        const ids = docRows.map(row => row.id);
        expect(new Set(ids).size).toBe(ids.length);
      });
    });
  }
});
