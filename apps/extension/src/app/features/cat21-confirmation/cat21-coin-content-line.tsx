import { styled } from 'leather-styles/jsx';
import type { CoinCardContentLine } from 'ordpool-sdk/core';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';

import { Cat21CountedList } from './cat21-counted-list';
import { shownAssetText } from './shown-asset-text';

interface Cat21CoinContentLineProps {
  line: CoinCardContentLine;
  /** A named asset, in the normal colour; "Plain bitcoin" and what is unknown about a coin are muted. */
  asset: boolean;
  testId: string;
}

/**
 * The line's words, with its identifier in the identifier face (FORM-CONCEPT
 * "Identifiers"): Fira Code for the shortened inscription id (an ord
 * inscription; a cat is named by its number or its sat, never an id), the text face
 * for the label, from the line's own `parts` (the SDK's `text` is the label,
 * a space and the short id). A line without an identifier (a numbered cat, a
 * rune, a rare sat) or without parts ("Plain bitcoin") stays as `text`.
 */
function lineContent(line: CoinCardContentLine, testId: string) {
  const short = line.parts?.short;
  if (line.parts == null || short == null) return shownAssetText(line.text);
  return (
    <>
      {line.parts.label}{' '}
      <styled.span fontFamily="'Fira Code', monospace" data-testid={`${testId}-id`}>
        {short}
      </styled.span>
    </>
  );
}

/**
 * One line of what a coin carries, as the SDK words it (`coinAssetLines`), on
 * a coin card and in the notice box alike: linked where the SDK gives a link,
 * the full value in `title` where the text shortens it. A line may break
 * anywhere (FORM-CONCEPT, coin cards): a rune name joined by "•" has no break
 * point and would otherwise run out of a 390 px card. A line that counts
 * (`collapsed`) opens its list (`Cat21CountedList`).
 */
export function Cat21CoinContentLine({ line, asset, testId }: Cat21CoinContentLineProps) {
  const title = line.title === null ? undefined : shownAssetText(line.title);
  if (line.items) return <Cat21CountedList label={line.text} lines={line.items} testId={testId} />;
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
        overflowWrap="anywhere"
        title={title}
        data-testid={testId}
      >
        {lineContent(line, testId)}
      </styled.button>
    );
  }
  return (
    <styled.span
      textStyle="body.02"
      color={asset ? undefined : 'ink.text-subdued'}
      overflowWrap="anywhere"
      title={title}
      data-testid={testId}
    >
      {lineContent(line, testId)}
    </styled.span>
  );
}
