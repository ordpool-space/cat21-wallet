import { Flex, styled } from 'leather-styles/jsx';

import { AssetLine, hrefForRow, useRuneEtchingTxids } from './cat21-funding-notice';
import {
  type FundingPickerModel,
  type FundingPickerRow,
  type FundingPickerUnpickable,
  pickerRuneNames,
} from './cat21-funding-notice.model';

interface Cat21FundingPickerProps {
  model: FundingPickerModel;
  /**
   * Whether the list is open. Held by the confirm route, not here: the picker
   * unmounts while the preview re-runs after a pick, and the list must come
   * back the way the person left it.
   */
  open: boolean;
  onToggle(): void;
  /** The person picked the coin at this outpoint. */
  onPick(outpoint: string): void;
  /** Explorer link for a txid; `null` where the network has no public explorer. */
  linkForTxid(txid: string): string | null;
  /** Sat page for a rare sat; `null` where there is none (off mainnet). */
  linkForSat(sat: string): string | null;
  /** Base URL of an ord JSON instance, to resolve a rune's etching transaction. */
  ordBaseUrl: string;
}

const UNPICKABLE_TEXT: Record<Exclude<FundingPickerUnpickable, 'cannot-fund'>, string> = {
  'unknown-content': 'Can’t be picked: what this coin carries could not be checked.',
  'unnamed-assets': 'Can’t be picked: this coin carries assets that could not be named.',
};

/**
 * Why a row cannot be picked. A coin the SDK could not fund the action with is
 * told apart by the SDK's own reason: with one, the transaction builder refused
 * the coin and no fee rate helps; without one, a lower fee rate may bring it
 * back.
 */
function unpickableText(row: FundingPickerRow): string {
  if (row.unpickable === 'cannot-fund') {
    return row.unavailableReason
      ? `Can’t be picked: ${row.unavailableReason}`
      : 'Can’t be picked: it does not cover this action at this fee rate. A lower fee rate may change that.';
  }
  return row.unpickable ? UNPICKABLE_TEXT[row.unpickable] : '';
}

/** The fee line, from the SDK's reading of the fee (`classifyCandidateFee`). */
function feeText(row: FundingPickerRow): string {
  if (row.feeSats == null || row.feeState === 'unavailable') return 'No fee at this rate';
  if (row.feeState === 'overpay' && row.absorbedSubDustSats != null) {
    return `Fee ${formatSats(row.feeSats)}, including ${formatSats(row.absorbedSubDustSats)} of change too small to send back`;
  }
  return `Fee ${formatSats(row.feeSats)}`;
}

function formatSats(sats: number): string {
  return `${sats.toLocaleString('en-US')} sats`;
}

/**
 * The coin picker of the confirm dialog (mint, transfer, buy): every covering
 * funding coin with its amount, the fee it would pay, the assets it carries
 * (named and linked) and which one is recommended. Collapsed behind a link
 * while the wallet's own choice may proceed; open on its own when Approve is
 * held until the person picks. Which coin is spent and what may be picked is
 * decided by the SDK and `describeFundingPicker`; this only renders it.
 */
export function Cat21FundingPicker({
  model,
  open,
  onToggle,
  onPick,
  linkForTxid,
  linkForSat,
  ordBaseUrl,
}: Cat21FundingPickerProps) {
  const runeTxids = useRuneEtchingTxids(pickerRuneNames(model), ordBaseUrl);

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
      {model.mustChoose ? null : (
        <styled.button
          type="button"
          onClick={onToggle}
          textStyle="label.02"
          textDecoration="underline"
          cursor="pointer"
          alignSelf="flex-start"
          data-testid="cat21-funding-picker-toggle"
        >
          {open ? 'Hide funding coins' : 'Change funding coin'}
        </styled.button>
      )}
      {open ? (
        <Flex direction="column" gap="space.02" role="radiogroup" aria-label="Funding coin">
          {model.rows.map(row => (
            <PickerRow
              key={row.outpoint}
              row={row}
              onPick={onPick}
              runeTxids={runeTxids}
              linkForTxid={linkForTxid}
              linkForSat={linkForSat}
            />
          ))}
        </Flex>
      ) : null}
    </Flex>
  );
}

interface PickerRowProps {
  row: FundingPickerRow;
  onPick(outpoint: string): void;
  runeTxids: Record<string, string>;
  linkForTxid(txid: string): string | null;
  linkForSat(sat: string): string | null;
}

function PickerRow({ row, onPick, runeTxids, linkForTxid, linkForSat }: PickerRowProps) {
  const pickable = row.unpickable == null;
  const reasonId = `cat21-funding-picker-reason-${row.outpoint}`;
  return (
    <Flex
      direction="column"
      gap="space.02"
      p="space.03"
      borderRadius="sm"
      border="default"
      backgroundColor={row.selected ? 'ink.background-secondary' : undefined}
      data-testid="cat21-funding-picker-row"
      data-outpoint={row.outpoint}
      data-selected={row.selected}
    >
      <styled.button
        type="button"
        role="radio"
        aria-checked={row.selected}
        aria-describedby={pickable ? undefined : reasonId}
        disabled={!pickable}
        onClick={() => onPick(row.outpoint)}
        textAlign="left"
        cursor={pickable ? 'pointer' : 'not-allowed'}
        data-testid="cat21-funding-picker-pick"
      >
        <Flex justifyContent="space-between" gap="space.03" alignItems="baseline">
          <styled.span textStyle="label.02">
            <span aria-hidden="true">{row.selected ? '● ' : '○ '}</span>
            {formatSats(row.valueSats)}
          </styled.span>
          {row.recommended ? (
            <styled.span
              textStyle="label.03"
              color="ink.text-subdued"
              data-testid="cat21-funding-picker-recommended"
            >
              Recommended
            </styled.span>
          ) : null}
        </Flex>
        <styled.span textStyle="body.02" color="ink.text-subdued">
          {feeText(row)}
        </styled.span>
      </styled.button>
      {row.clean ? (
        <styled.span textStyle="body.02" color="ink.text-subdued">
          Plain Bitcoin, carries no assets
        </styled.span>
      ) : (
        row.assets.map(asset => (
          <AssetLine
            key={asset.key}
            label={asset.label}
            name={asset.name}
            title={asset.title}
            href={hrefForRow(asset, runeTxids, linkForTxid, linkForSat)}
            testId="cat21-funding-picker-asset"
          />
        ))
      )}
      {row.unpickable ? (
        <styled.span
          id={reasonId}
          textStyle="body.02"
          color="ink.text-subdued"
          data-testid="cat21-funding-picker-unpickable"
        >
          {unpickableText(row)}
        </styled.span>
      ) : null}
    </Flex>
  );
}
