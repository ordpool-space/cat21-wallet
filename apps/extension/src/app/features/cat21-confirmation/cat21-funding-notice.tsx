import { useQuery } from '@tanstack/react-query';
import { Flex, styled } from 'leather-styles/jsx';
import { resolveRuneEtchingTxid } from 'ordpool-sdk/core';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';

import {
  type FundingAssetRow,
  type FundingNoticeModel,
  namedNoticeChrome,
  noticeRuneNames,
} from './cat21-funding-notice.model';

/** Funding-safety notice, rendered from the `FundingNoticeModel`. */
interface Cat21FundingNoticeProps {
  model: FundingNoticeModel;
  /** Explorer link for a txid; `null` where the network has no public explorer
   * (regtest), so the asset renders named but unlinked. */
  linkForTxid(txid: string): string | null;
  /** Sat page for a rare sat; `null` where there is none (off mainnet). */
  linkForSat(sat: string): string | null;
  /** Base URL of an ord JSON instance, to resolve a rune's etching transaction. */
  ordBaseUrl: string;
  /** Opens the coin list, from the box's action. */
  onChooseCoin(): void;
}

/**
 * name→txid for rune etching links. A name absent from the map (reserved rune,
 * unknown, or not yet resolved: `resolveRuneEtchingTxid` returns `null` for all
 * three) renders as plain text. `null` is not cached, so a transient miss retries.
 */
export function useRuneEtchingTxids(
  runeNames: readonly string[],
  ordBaseUrl: string
): Record<string, string> {
  const query = useQuery({
    queryKey: ['cat21-rune-etchings', ordBaseUrl, [...runeNames].sort()],
    enabled: runeNames.length > 0,
    queryFn: async (): Promise<Record<string, string>> => {
      const entries = await Promise.all(
        runeNames.map(async name => {
          const txid = await resolveRuneEtchingTxid(name, { ordBaseUrl });
          return { name, txid };
        })
      );
      const map: Record<string, string> = {};
      for (const { name, txid } of entries) {
        if (txid != null) map[name] = txid;
      }
      return map;
    },
  });
  return query.data ?? {};
}

interface AssetLineProps {
  label: string;
  name: string;
  /** The full value behind a shortened `name`, shown on hover. */
  title: string | null;
  href: string | null;
  /** The notice's rows and the picker's rows are told apart in e2e. */
  testId?: string;
}

/** One named asset line: a label plus, when there is a tx to point at, a link. */
export function AssetLine({
  label,
  name,
  title,
  href,
  testId = 'cat21-funding-notice-asset',
}: AssetLineProps) {
  return (
    <Flex justifyContent="space-between" gap="space.04" alignItems="baseline">
      <styled.span textStyle="label.02" color="ink.text-subdued" flexShrink={0}>
        {label}
      </styled.span>
      {href ? (
        <styled.button
          type="button"
          onClick={() => openInNewTab(href)}
          textStyle="mono.02"
          fontFamily="monospace"
          textDecoration="underline"
          cursor="pointer"
          textAlign="right"
          title={title ?? undefined}
          data-testid={testId}
        >
          {name}
        </styled.button>
      ) : (
        <styled.span
          textStyle="mono.02"
          fontFamily="monospace"
          textAlign="right"
          title={title ?? undefined}
          data-testid={testId}
        >
          {name}
        </styled.span>
      )}
    </Flex>
  );
}

/**
 * A row's link: the sat page for a rare sat, otherwise the synchronous txid
 * link, upgraded with the async rune etching.
 */
export function hrefForRow(
  row: FundingAssetRow,
  runeTxids: Record<string, string>,
  linkForTxid: (txid: string) => string | null,
  linkForSat: (sat: string) => string | null
): string | null {
  if (row.linkSat != null) return linkForSat(row.linkSat);
  const txid = row.runeName ? runeTxids[row.runeName] : row.linkTxid;
  if (!txid) return null;
  return linkForTxid(txid);
}

export function Cat21FundingNotice({
  model,
  linkForTxid,
  linkForSat,
  ordBaseUrl,
  onChooseCoin,
}: Cat21FundingNoticeProps) {
  const runeTxids = useRuneEtchingTxids(noticeRuneNames(model), ordBaseUrl);

  if (model.kind === 'none') return null;

  if (model.kind === 'checking') {
    return (
      <styled.p
        textStyle="body.02"
        color="ink.text-subdued"
        data-testid="cat21-funding-notice-checking"
      >
        Checking that this action won’t spend a coin carrying an asset…
      </styled.p>
    );
  }

  if (model.kind === 'insufficient' || model.kind === 'unavailable') {
    // Same box, distinct testid so the CTA gate (isApproveBlocked) is observable:
    // `insufficient` leaves Approve live, `unavailable` holds it.
    return (
      <Flex
        direction="column"
        gap="space.02"
        p="space.04"
        borderRadius="sm"
        backgroundColor="ink.background-secondary"
        data-testid={`cat21-funding-notice-${model.kind}`}
      >
        <styled.span textStyle="label.01">Can’t fund this action</styled.span>
        <styled.p textStyle="body.02" color="ink.text-subdued">
          {model.reason}
        </styled.p>
      </Flex>
    );
  }

  // `assets` (the human may proceed) and `assets-blocked` (Approve held) name the
  // same rows; the testid tells them apart so the CTA gate is observable.
  const chrome = namedNoticeChrome(model);
  return (
    <Flex
      direction="column"
      gap="space.03"
      p="space.04"
      borderRadius="sm"
      backgroundColor="ink.background-secondary"
      data-testid={chrome.testId}
    >
      <styled.span textStyle="label.01">{chrome.heading}</styled.span>
      <Flex direction="column" gap="space.02">
        {model.rows.map(row => (
          <AssetLine
            key={row.key}
            label={row.label}
            name={row.name}
            title={row.title}
            href={hrefForRow(row, runeTxids, linkForTxid, linkForSat)}
          />
        ))}
      </Flex>
      <styled.p textStyle="body.02" color="ink.text-subdued">
        {model.intro}
      </styled.p>
      <styled.button
        type="button"
        onClick={onChooseCoin}
        textStyle="label.02"
        textDecoration="underline"
        cursor="pointer"
        alignSelf="flex-start"
        data-testid="cat21-funding-notice-choose-coin"
      >
        {chrome.action}
      </styled.button>
    </Flex>
  );
}
