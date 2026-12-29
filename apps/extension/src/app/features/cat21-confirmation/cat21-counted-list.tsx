import { Flex, styled } from 'leather-styles/jsx';
import {
  type CoinCardContentLine,
  type CoinLinkFor,
  type SentenceCount,
  namedAssetLines,
} from 'ordpool-sdk/core';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';

import { shownAssetText } from './shown-asset-text';

/**
 * The rows get a scroll area of their own, so the buttons under a list of
 * hundreds stay where they are.
 */
const listMaxHeight = '200px';

interface Cat21CountedListProps {
  /** The words that stand for the list, as the SDK's sentence or line has them. */
  label: string;
  /** Every asset behind the words, one line each, as the SDK names it. */
  lines: readonly CoinCardContentLine[];
  testId: string;
}

/**
 * The assets behind a count ("12 inscriptions"), or the one inscription whose
 * id a sentence shortens, closed until the person opens it. The heading and the rows are the SDK's. Nothing is loaded for a row; a
 * link opens its page on a click.
 */
export function Cat21CountedList({ label, lines, testId }: Cat21CountedListProps) {
  const shownLabel = shownAssetText(label);
  return (
    <styled.details width="100%" data-testid={testId}>
      <styled.summary
        display="list-item"
        listStylePosition="inside"
        textStyle="body.02"
        textDecoration="underline"
        cursor="pointer"
        overflowWrap="anywhere"
        data-testid={`${testId}-label`}
      >
        {shownLabel}
      </styled.summary>
      <Flex
        direction="column"
        alignItems="flex-start"
        gap="space.01"
        mt="space.02"
        maxHeight={listMaxHeight}
        overflowY="auto"
        role="group"
        aria-label={shownLabel}
        tabIndex={0}
        data-testid={`${testId}-rows`}
      >
        {lines.map((line, index) => (
          <CountedRow key={index} line={line} testId={`${testId}-row`} />
        ))}
      </Flex>
    </styled.details>
  );
}

/** One asset of the list, with its whole id: here there is room for it. */
function CountedRow({ line, testId }: { line: CoinCardContentLine; testId: string }) {
  const id = line.parts?.id;
  const text = shownAssetText(id ? `${line.parts?.label} ${id}` : line.text);
  const title = line.title === null ? undefined : shownAssetText(line.title);
  const { href } = line;
  if (href === null) {
    return (
      <styled.span textStyle="body.02" overflowWrap="anywhere" title={title} data-testid={testId}>
        {text}
      </styled.span>
    );
  }
  return (
    <styled.button
      type="button"
      onClick={() => openInNewTab(href)}
      textStyle="body.02"
      textDecoration="underline"
      cursor="pointer"
      textAlign="left"
      overflowWrap="anywhere"
      title={title}
      data-testid={testId}
    >
      {text}
    </styled.button>
  );
}

interface Cat21SentenceCountsProps {
  /** The counts of one or more sentences, in the order they are read (`ToldSentence.counts`). */
  counts: readonly SentenceCount[];
  linkFor: CoinLinkFor;
  testId: string;
}

/** The list behind every count of a sentence, one after the other. */
export function Cat21SentenceCounts({ counts, linkFor, testId }: Cat21SentenceCountsProps) {
  return counts.map((count, index) => (
    <Cat21CountedList
      key={index}
      label={count.label}
      lines={namedAssetLines(count.items, { linkFor })}
      testId={testId}
    />
  ));
}
