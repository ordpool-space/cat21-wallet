import { Flex, styled } from 'leather-styles/jsx';
import { COIN_LIST_ARIA_LABEL, COST_LINE_LABELS } from 'ordpool-sdk/core';

import { Cat21CoinContentLine } from './cat21-coin-content-line';
import type { FundingPickerModel, FundingPickerRow } from './cat21-funding-notice.model';
import { shownAssetText } from './shown-asset-text';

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
  /** The card's "Check again": scan the coins once more (re-runs the preview). */
  onScan(): void;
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
export function Cat21FundingPicker({ model, open, onPick, onScan }: Cat21FundingPickerProps) {
  return (
    <Flex direction="column" gap="space.03" data-testid="cat21-funding-picker">
      {model.dropped ? (
        <styled.p
          textStyle="body.02"
          color="ink.text-subdued"
          overflowWrap="anywhere"
          data-testid="cat21-funding-picker-dropped"
        >
          {model.dropped}
        </styled.p>
      ) : null}
      {open ? (
        <Flex direction="column" gap="space.02">
          {model.listLine ? (
            <styled.p
              textStyle="body.02"
              overflowWrap="anywhere"
              data-testid="cat21-funding-picker-list-line"
            >
              {shownAssetText(model.listLine)}
            </styled.p>
          ) : null}
          <styled.span textStyle="label.02" data-testid="cat21-funding-picker-title">
            {COST_LINE_LABELS.payFromHeading}
          </styled.span>
          <Flex
            direction="column"
            gap="space.02"
            role="radiogroup"
            aria-label={COIN_LIST_ARIA_LABEL}
          >
            {model.rows.map(row => (
              <PickerRow key={row.card.outpoint} row={row} onPick={onPick} onScan={onScan} />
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
  onScan(): void;
}

function PickerRow({ row, onPick, onScan }: PickerRowProps) {
  const { card } = row;
  const reasonId = `cat21-funding-picker-reason-${card.outpoint}`;
  return (
    <Flex
      direction="column"
      gap="space.02"
      p="space.03"
      borderRadius="sm"
      border="default"
      opacity={row.pickable ? undefined : cannotFundOpacity}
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
        {card.feeLine ? (
          <styled.span
            display="block"
            textStyle="body.02"
            color="ink.text-subdued"
            data-testid="cat21-funding-picker-fee"
          >
            {card.feeLine}
          </styled.span>
        ) : null}
        <styled.span
          display="block"
          textStyle="body.02"
          fontFamily="'Fira Code', monospace"
          color="ink.text-subdued"
          title={card.outpointTitle}
          data-testid="cat21-funding-picker-outpoint"
        >
          {card.outpointLine}
        </styled.span>
      </styled.button>
      {card.contentLines.length > 0 ? (
        <Flex direction="column" gap="space.01">
          {card.contentLines.map(line => (
            <Cat21CoinContentLine
              key={line.text}
              line={line}
              asset={row.namedAssets}
              testId={
                row.namedAssets ? 'cat21-funding-picker-asset' : 'cat21-funding-picker-content'
              }
            />
          ))}
        </Flex>
      ) : null}
      {row.landingRefusal ? (
        // The landing check's refusal of this coin, in the SDK's words: a
        // checkbox lifts it ('confirm') or nothing does ('hard').
        <styled.span
          textStyle="body.02"
          overflowWrap="anywhere"
          data-testid="cat21-funding-picker-landing-refusal"
          data-kind={row.landingRefusal.kind}
        >
          {shownAssetText(row.landingRefusal.userMessage)}
        </styled.span>
      ) : null}
      {card.statusNotes.map(note => (
        <styled.span
          key={note}
          textStyle="body.02"
          color="ink.text-subdued"
          overflowWrap="anywhere"
          data-testid="cat21-funding-picker-status"
        >
          {note}
        </styled.span>
      ))}
      {card.scanAction ? (
        <styled.button
          type="button"
          onClick={onScan}
          textStyle="body.02"
          textDecoration="underline"
          cursor="pointer"
          alignSelf="flex-start"
          data-testid="cat21-funding-picker-scan"
        >
          {card.scanAction.label}
        </styled.button>
      ) : null}
      {card.disabledReason ? (
        <styled.span
          id={reasonId}
          textStyle="body.02"
          color="ink.text-subdued"
          overflowWrap="anywhere"
          data-testid="cat21-funding-picker-unpickable"
        >
          {card.disabledReason}
        </styled.span>
      ) : null}
    </Flex>
  );
}
