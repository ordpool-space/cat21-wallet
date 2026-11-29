import { useState } from 'react';

import { Flex, styled } from 'leather-styles/jsx';
import { formatSats } from 'ordpool-sdk/core';

import { noBreakSpace } from '@app/common/no-break-space';

import { type CostLineModel, costLineTipText, formatCostAmount } from './cat21-cost-line.model';
import { truncateMiddle } from './cat21-funding-notice.model';

interface Cat21CostLineProps {
  model: CostLineModel;
  /** A sat amount in the person's fiat currency, or null when there is no rate. */
  fiat(sats: number): string | null;
  /** Opens the coin list, from "Change" beside the coin the payment comes from. */
  onChangeCoin(): void;
}

function formatVsize(vsize: number): string {
  return `${formatSats(vsize)}${noBreakSpace}vB`;
}

/**
 * The cost line (FORM-CONCEPT "Cost line"): what the person pays in sats and
 * fiat and the size of the transaction, muted, in one line; the parts behind
 * one "Details" disclosure, each in sats and fiat, then the change, the coin
 * it is paid from with "Change" to open the coin list, and, last, the size
 * again.
 */
export function Cat21CostLine({ model, fiat, onChangeCoin }: Cat21CostLineProps) {
  const [open, setOpen] = useState(false);
  return (
    <Flex direction="column" gap="space.02" data-testid="cat21-cost-line">
      <Flex justifyContent="space-between" alignItems="baseline" gap="space.03">
        <styled.span textStyle="label.01" data-testid="cat21-cost-you-pay">
          You pay{noBreakSpace}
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
        <Flex direction="column" gap="space.01" data-testid="cat21-cost-details">
          {model.parts.map(part => (
            <Flex key={part.testId} justifyContent="space-between" gap="space.03">
              <styled.span textStyle="caption.01" color="ink.text-subdued">
                {part.label}
              </styled.span>
              <styled.span textStyle="caption.01" title={part.title} data-testid={part.testId}>
                {formatCostAmount(part.sats, fiat(part.sats))}
              </styled.span>
            </Flex>
          ))}
          <Flex justifyContent="space-between" gap="space.03">
            <styled.span textStyle="caption.01" color="ink.text-subdued">
              Change back to you
            </styled.span>
            <styled.span textStyle="caption.01" data-testid="cat21-cost-part-change">
              {formatCostAmount(model.changeSats, fiat(model.changeSats))}
            </styled.span>
          </Flex>
          <Flex justifyContent="space-between" gap="space.03">
            <styled.span textStyle="caption.01" color="ink.text-subdued">
              Paid from
            </styled.span>
            <Flex gap="space.02" alignItems="baseline">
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
          <styled.span textStyle="caption.01" color="ink.text-subdued">
            Size{noBreakSpace}
            {formatVsize(model.vsize)}
          </styled.span>
        </Flex>
      ) : null}
    </Flex>
  );
}
