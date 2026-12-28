import { Fragment } from 'react';

import { Flex, styled } from 'leather-styles/jsx';
import type { CoinLinkFor, ToldSentence } from 'ordpool-sdk/core';

import { Cat21SentenceCounts } from './cat21-counted-list';
import { shownAssetText } from './shown-asset-text';

interface Cat21InfoLinesProps {
  /** The SDK's lines for what stays the wallet's own, with the list behind every count. */
  lines: readonly ToldSentence[];
  linkFor: CoinLinkFor;
  testId: string;
}

/**
 * What stays the wallet's own, in the SDK's words: plain information, without a box
 * and never a gate. Nothing without a line.
 */
export function Cat21InfoLines({ lines, linkFor, testId }: Cat21InfoLinesProps) {
  if (lines.length === 0) return null;
  return (
    <Flex direction="column" gap="space.01" data-testid={testId}>
      {lines.map((line, index) => (
        <Fragment key={index}>
          <styled.p
            textStyle="body.02"
            color="ink.text-subdued"
            overflowWrap="anywhere"
            data-testid={`${testId}-line`}
          >
            {shownAssetText(line.text)}
          </styled.p>
          <Cat21SentenceCounts counts={line.counts} linkFor={linkFor} testId={`${testId}-count`} />
        </Fragment>
      ))}
    </Flex>
  );
}
