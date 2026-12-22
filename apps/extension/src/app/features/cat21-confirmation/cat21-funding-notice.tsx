import { useQuery } from '@tanstack/react-query';
import { Flex, styled } from 'leather-styles/jsx';
import { resolveRuneEtchingTxid } from 'ordpool-sdk/core';

import { Cat21CoinContentLine } from './cat21-coin-content-line';
import {
  type FundingNoticeModel,
  type FundingViewContext,
  ONE_COIN_PAYS,
  assetNoticeChrome,
  fundingNoticeText,
} from './cat21-funding-notice.model';

/** Funding-safety notice, rendered from the `FundingNoticeModel`. */
interface Cat21FundingNoticeProps {
  model: FundingNoticeModel;
  /** Links, rune etchings and the wallet's layout for the box's words. */
  context: FundingViewContext;
  /** What is kept back at the payment address (`heldBackLines`), told under missing funds. */
  heldBack: string[];
  /** Whether the free coins would cover only together (`oneCoinHasToCover`). */
  oneCoinPays: boolean;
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

export function Cat21FundingNotice({
  model,
  context,
  heldBack,
  oneCoinPays,
  onChooseCoin,
}: Cat21FundingNoticeProps) {
  // `pick-required` has no box: the opened coin list carries its words.
  if (model.kind === 'none' || model.kind === 'pick-required') return null;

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
    // Same box, distinct testid so the reason Approve is held is observable:
    // `insufficient` is a lack of funds, `unavailable` a check that gave no answer.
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
        <styled.p
          textStyle="body.02"
          color="ink.text-subdued"
          overflowWrap="anywhere"
          data-testid="cat21-funding-notice-reason"
        >
          {model.reason}
        </styled.p>
        {model.kind === 'insufficient' && oneCoinPays ? (
          <styled.p
            textStyle="body.02"
            color="ink.text-subdued"
            data-testid="cat21-funding-notice-one-coin"
          >
            {ONE_COIN_PAYS}
          </styled.p>
        ) : null}
        {model.kind === 'insufficient'
          ? heldBack.map(line => (
              <styled.p
                key={line}
                textStyle="body.02"
                color="ink.text-subdued"
                data-testid="cat21-funding-notice-held-back"
              >
                {line}
              </styled.p>
            ))
          : null}
      </Flex>
    );
  }

  // `assets` (the human may proceed) and `assets-blocked` (Approve held) word
  // the box from the SDK; the testid tells them apart so the CTA gate is observable.
  const chrome = assetNoticeChrome(model);
  const view = fundingNoticeText(model, context);
  if (view == null) return null;
  return (
    <Flex
      direction="column"
      gap="space.03"
      p="space.04"
      borderRadius="sm"
      backgroundColor="ink.background-secondary"
      data-testid={chrome.testId}
    >
      <styled.span textStyle="label.01" data-testid="cat21-funding-notice-heading">
        {view.heading}
      </styled.span>
      {view.assetLines.length > 0 ? (
        <Flex direction="column" gap="space.02">
          {view.assetLines.map(line => (
            <Cat21CoinContentLine
              key={line.text}
              line={line}
              asset
              testId="cat21-funding-notice-asset"
            />
          ))}
        </Flex>
      ) : null}
      <styled.p
        textStyle="body.02"
        color="ink.text-subdued"
        overflowWrap="anywhere"
        data-testid="cat21-funding-notice-sentence"
      >
        {view.sentence}
      </styled.p>
      {view.layoutLine ? (
        <styled.p
          textStyle="body.02"
          color="ink.text-subdued"
          overflowWrap="anywhere"
          data-testid="cat21-funding-notice-layout"
        >
          {view.layoutLine}
        </styled.p>
      ) : null}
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
