import { useState } from 'react';

import { Flex, styled } from 'leather-styles/jsx';
import { LEDGER_LABELS, NBSP, formatSats } from 'ordpool-sdk/core';

import {
  type CostLineModel,
  costLedger,
  costLineTipText,
  formatCostAmount,
} from './cat21-cost-line.model';
import { truncateMiddle } from './cat21-funding-notice.model';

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
 * "Details" disclosure a table with a label, a sat and a fiat column (no fiat
 * column without a rate): the parts, the change, and last the coin it is
 * paid from with "Change" to open the coin list. A row stays on one line where
 * the column holds it; otherwise its label wraps between words and the
 * amounts stay whole on the label's first line, right-aligned. The popup is
 * narrower than 576 px, so the table has no vB column and the line above
 * carries the size. Where "Paid from" does not fit on one line, the outpoint
 * and "Change" move to the next line as one unit, flush right.
 */
export function Cat21CostLine({ model, fiat, onChangeCoin }: Cat21CostLineProps) {
  const [open, setOpen] = useState(false);
  const ledger = costLedger(model, fiat);
  return (
    <Flex direction="column" gap="space.02" data-testid="cat21-cost-line">
      <Flex justifyContent="space-between" alignItems="baseline" gap="space.03">
        <styled.span textStyle="label.01" data-testid="cat21-cost-you-pay">
          You pay{NBSP}
          {formatCostAmount(model.youPaySats, fiat(model.youPaySats))}
          {model.tip == null ? null : (
            <styled.span title={model.tip.address} data-testid="cat21-cost-tip">
              {costLineTipText(model.tip)}
            </styled.span>
          )}
        </styled.span>
        <styled.span textStyle="caption.01" color="ink.text-subdued" data-testid="cat21-cost-vsize">
          {formatVsize(model.vsize)}
        </styled.span>
      </Flex>
      <styled.button
        type="button"
        textStyle="caption.01"
        textDecoration="underline"
        alignSelf="flex-start"
        cursor="pointer"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid="cat21-cost-details-toggle"
      >
        Details
      </styled.button>
      {open ? (
        <styled.div
          display="grid"
          gridTemplateColumns={
            ledger.fiatColumn ? 'minmax(0, 1fr) auto auto' : 'minmax(0, 1fr) auto'
          }
          alignItems="baseline"
          columnGap="space.03"
          rowGap="space.01"
          role="table"
          aria-label="Cost details"
          data-testid="cat21-cost-details"
        >
          {ledger.rows.map(row => (
            <styled.div key={row.testId} display="contents" role="row">
              <styled.span
                textStyle="caption.01"
                color="ink.text-subdued"
                overflowWrap="anywhere"
                role="cell"
                title={row.title}
                data-testid={`${row.testId}-label`}
              >
                {row.label}
              </styled.span>
              <styled.span
                textStyle="caption.01"
                textAlign="right"
                whiteSpace="nowrap"
                fontVariantNumeric="tabular-nums"
                role="cell"
                data-ledger-value="sat"
                data-testid={row.testId}
              >
                {row.sat}
              </styled.span>
              {ledger.fiatColumn ? (
                <styled.span
                  textStyle="caption.01"
                  textAlign="right"
                  whiteSpace="nowrap"
                  fontVariantNumeric="tabular-nums"
                  role="cell"
                  data-ledger-value="fiat"
                  data-testid={`${row.testId}-fiat`}
                >
                  {row.fiat}
                </styled.span>
              ) : null}
            </styled.div>
          ))}
          <Flex
            gridColumn="1 / -1"
            flexWrap="wrap"
            justifyContent="space-between"
            alignItems="baseline"
            columnGap="space.03"
            role="row"
            data-testid="cat21-cost-paid-from-row"
          >
            <styled.span
              textStyle="caption.01"
              color="ink.text-subdued"
              whiteSpace="nowrap"
              role="cell"
              data-testid="cat21-cost-paid-from-label"
            >
              {LEDGER_LABELS.paidFrom}
            </styled.span>
            <Flex
              gap="space.02"
              alignItems="baseline"
              marginLeft="auto"
              whiteSpace="nowrap"
              role="cell"
              data-testid="cat21-cost-paid-from-unit"
            >
              <styled.span
                textStyle="caption.01"
                fontFamily="monospace"
                title={`${model.paidFrom.txid}:${model.paidFrom.vout}`}
                data-testid="cat21-cost-paid-from"
              >
                {truncateMiddle(model.paidFrom.txid)}:{model.paidFrom.vout}
              </styled.span>
              <styled.button
                type="button"
                textStyle="caption.01"
                textDecoration="underline"
                cursor="pointer"
                onClick={onChangeCoin}
                data-testid="cat21-cost-change-coin"
              >
                Change
              </styled.button>
            </Flex>
          </Flex>
        </styled.div>
      ) : null}
    </Flex>
  );
}
