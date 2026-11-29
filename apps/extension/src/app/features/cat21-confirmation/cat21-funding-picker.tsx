import { Flex, styled } from 'leather-styles/jsx';
import { COIN_LIST_ARIA_LABEL, COIN_LIST_TITLE, type CoinCardContentLine } from 'ordpool-sdk/core';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';

import type { FundingPickerModel, FundingPickerRow } from './cat21-funding-notice.model';

/** A card whose coin cannot pay for the action is dimmed (FORM-CONCEPT "The coin list"). */
const cannotFundOpacity = 0.5;

interface Cat21FundingPickerProps {
  model: FundingPickerModel;
  /**
   * Whether the list is open. Held by the confirm route, not here: the picker
   * unmounts while the preview re-runs after a pick, and the list must come
   * back the way the person left it.
   */
  open: boolean;
  /** The person picked the coin at this outpoint. */
  onPick(outpoint: string): void;
}

/**
 * The coin picker of the confirm dialog (mint, transfer, buy): one card per
 * covering funding coin. Every string on a card comes from the SDK's
 * `coinCardView` (HQ FORM-CONCEPT.md, "The coin list") and is rendered
 * verbatim; this owns only the layout and the radio. Closed while the wallet's
 * own choice may proceed; it opens from "Change" beside the coin the cost line
 * says it pays from, from the asset notice's action, and on its own when
 * Approve is held until the person picks. Which coin is spent and what may be
 * picked is decided by the SDK and `describeFundingPicker`.
 */
export function Cat21FundingPicker({ model, open, onPick }: Cat21FundingPickerProps) {
  return (
    <Flex direction="column" gap="space.03" data-testid="cat21-funding-picker">
      {model.dropped ? (
        <styled.p
          textStyle="body.02"
          color="ink.text-subdued"
          data-testid="cat21-funding-picker-dropped"
        >
          {model.dropped}
        </styled.p>
      ) : null}
      {open ? (
        <Flex direction="column" gap="space.02">
          <styled.span textStyle="label.02" data-testid="cat21-funding-picker-title">
            {COIN_LIST_TITLE}
          </styled.span>
          <Flex
            direction="column"
            gap="space.02"
            role="radiogroup"
            aria-label={COIN_LIST_ARIA_LABEL}
          >
            {model.rows.map(row => (
              <PickerRow key={row.card.outpoint} row={row} onPick={onPick} />
            ))}
          </Flex>
        </Flex>
      ) : null}
    </Flex>
  );
}

interface PickerRowProps {
  row: FundingPickerRow;
  onPick(outpoint: string): void;
}

function PickerRow({ row, onPick }: PickerRowProps) {
  const { card } = row;
  const reasonId = `cat21-funding-picker-reason-${card.outpoint}`;
  // A coin of unknown content is held with its content line as the reason, so
  // that line is what the radio points at; a coin that cannot fund points at
  // the SDK's "Can’t be picked: " line.
  const contentId = row.held === 'unknown-content' ? reasonId : undefined;
  return (
    <Flex
      direction="column"
      gap="space.02"
      p="space.03"
      borderRadius="sm"
      border="default"
      opacity={row.held === 'cannot-fund' ? cannotFundOpacity : undefined}
      backgroundColor={card.picked ? 'ink.background-secondary' : undefined}
      data-testid="cat21-funding-picker-row"
      data-outpoint={card.outpoint}
      data-selected={card.picked}
    >
      <styled.button
        type="button"
        role="radio"
        aria-checked={card.picked}
        aria-describedby={row.pickable ? undefined : reasonId}
        disabled={!row.pickable}
        onClick={() => onPick(card.outpoint)}
        textAlign="left"
        cursor={row.pickable ? 'pointer' : 'not-allowed'}
        data-testid="cat21-funding-picker-pick"
      >
        <Flex justifyContent="space-between" gap="space.03" alignItems="baseline">
          <styled.span textStyle="body.02" data-testid="cat21-funding-picker-amount">
            <span aria-hidden="true">{card.picked ? '● ' : '○ '}</span>
            {card.amountLabel}
          </styled.span>
          {card.badge ? (
            <styled.span
              textStyle="label.03"
              color="ink.text-subdued"
              data-testid="cat21-funding-picker-recommended"
            >
              {card.badge}
            </styled.span>
          ) : null}
        </Flex>
        <styled.span
          display="block"
          textStyle="body.02"
          color="ink.text-subdued"
          title={card.outpointTitle}
          data-testid="cat21-funding-picker-meta"
        >
          {card.metaLine}
        </styled.span>
      </styled.button>
      {card.contentLines.length > 0 ? (
        <Flex direction="column" gap="space.01" id={contentId}>
          {card.contentLines.map(line => (
            <ContentLine key={line.text} line={line} asset={row.namedAssets} />
          ))}
        </Flex>
      ) : null}
      {card.statusNotes.map(note => (
        <styled.span
          key={note}
          textStyle="body.02"
          color="ink.text-subdued"
          data-testid="cat21-funding-picker-status"
        >
          {note}
        </styled.span>
      ))}
      {row.held === 'cannot-fund' ? (
        <styled.span
          id={reasonId}
          textStyle="body.02"
          color="ink.text-subdued"
          data-testid="cat21-funding-picker-unpickable"
        >
          {card.disabledReason}
        </styled.span>
      ) : null}
    </Flex>
  );
}

interface ContentLineProps {
  line: CoinCardContentLine;
  /** A named asset, in the normal colour; "Plain bitcoin" and the unknown-content sentences are muted. */
  asset: boolean;
}

/** One line of what a coin carries, linked where the SDK gives a link. */
function ContentLine({ line, asset }: ContentLineProps) {
  const testId = asset ? 'cat21-funding-picker-asset' : 'cat21-funding-picker-content';
  if (line.href) {
    const href = line.href;
    return (
      <styled.button
        type="button"
        onClick={() => openInNewTab(href)}
        textStyle="body.02"
        textDecoration="underline"
        cursor="pointer"
        textAlign="left"
        title={line.title ?? undefined}
        data-testid={testId}
      >
        {line.text}
      </styled.button>
    );
  }
  return (
    <styled.span
      textStyle="body.02"
      color={asset ? undefined : 'ink.text-subdued'}
      title={line.title ?? undefined}
      data-testid={testId}
    >
      {line.text}
    </styled.span>
  );
}
