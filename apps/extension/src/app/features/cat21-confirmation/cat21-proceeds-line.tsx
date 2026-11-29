import { useState } from 'react';

import { Flex, styled } from 'leather-styles/jsx';

import { noBreakSpace } from '@app/common/no-break-space';

import { type ProceedsLineModel, formatCostAmount } from './cat21-cost-line.model';

interface Cat21ProceedsLineProps {
  model: ProceedsLineModel;
  /** A sat amount in the person's fiat currency, or null when there is no rate. */
  fiat(sats: number): string | null;
}

/**
 * The line of a listing or an accept (FORM-CONCEPT "Cost line"): what the
 * person gets, in sats and fiat, and no size, since they pay nothing; behind
 * "Details" the cat's own sats, which come back with the price.
 */
export function Cat21ProceedsLine({ model, fiat }: Cat21ProceedsLineProps) {
  const [open, setOpen] = useState(false);
  return (
    <Flex direction="column" gap="space.02" data-testid="cat21-proceeds-line">
      <styled.span textStyle="label.01" data-testid="cat21-proceeds-you-get">
        You get{noBreakSpace}
        {formatCostAmount(model.youGetSats, fiat(model.youGetSats))}
      </styled.span>
      {model.catSats == null ? null : (
        <>
          <styled.button
            type="button"
            textStyle="caption.01"
            textDecoration="underline"
            alignSelf="flex-start"
            cursor="pointer"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            data-testid="cat21-proceeds-details-toggle"
          >
            Details
          </styled.button>
          {open ? (
            <Flex
              justifyContent="space-between"
              gap="space.03"
              data-testid="cat21-proceeds-details"
            >
              <styled.span textStyle="caption.01" color="ink.text-subdued">
                The cat's own sats, paid back to you
              </styled.span>
              <styled.span textStyle="caption.01" data-testid="cat21-proceeds-cat-sats">
                {formatCostAmount(model.catSats, fiat(model.catSats))}
              </styled.span>
            </Flex>
          ) : null}
        </>
      )}
    </Flex>
  );
}
