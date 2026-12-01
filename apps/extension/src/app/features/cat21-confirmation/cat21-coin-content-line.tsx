import { styled } from 'leather-styles/jsx';
import type { CoinAssetPart, CoinCardContentLine } from 'ordpool-sdk/core';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';

interface Cat21CoinContentLineProps {
  line: CoinCardContentLine;
  /** A named asset, in the normal colour; "Plain bitcoin" and what is unknown about a coin are muted. */
  asset: boolean;
  /** The same line in parts (`coinAssetParts`), or none: its identifier is set apart. */
  part?: CoinAssetPart;
  testId: string;
}

/**
 * The line's words, with its identifier in the identifier face (FORM-CONCEPT
 * "Identifiers"): Fira Code for the shortened inscription id, the text face
 * for the label. A line without an identifier (a numbered cat, a rune, a rare
 * sat), or one whose parts do not spell its text, stays as the SDK words it.
 */
function lineContent(line: CoinCardContentLine, part: CoinAssetPart | undefined, testId: string) {
  if (part == null || part.short == null || `${part.label} ${part.short}` !== line.text) {
    return line.text;
  }
  return (
    <>
      {part.label}{' '}
      <styled.span fontFamily="'Fira Code', monospace" data-testid={`${testId}-id`}>
        {part.short}
      </styled.span>
    </>
  );
}

/**
 * One line of what a coin carries, as the SDK words it (`coinAssetLines`), on
 * a coin card and in the notice box alike: linked where the SDK gives a link,
 * the full value in `title` where the text shortens it. A line may break
 * anywhere (FORM-CONCEPT, coin cards): a rune name joined by "•" has no break
 * point and would otherwise run out of a 390 px card.
 */
export function Cat21CoinContentLine({ line, asset, part, testId }: Cat21CoinContentLineProps) {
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
        title={line.title ?? undefined}
        data-testid={testId}
      >
        {lineContent(line, part, testId)}
      </styled.button>
    );
  }
  return (
    <styled.span
      textStyle="body.02"
      color={asset ? undefined : 'ink.text-subdued'}
      overflowWrap="anywhere"
      title={line.title ?? undefined}
      data-testid={testId}
    >
      {lineContent(line, part, testId)}
    </styled.span>
  );
}
