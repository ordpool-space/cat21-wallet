import { styled } from 'leather-styles/jsx';
import type { CoinCardContentLine } from 'ordpool-sdk/core';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';

interface Cat21CoinContentLineProps {
  line: CoinCardContentLine;
  /** A named asset, in the normal colour; "Plain bitcoin" and what is unknown about a coin are muted. */
  asset: boolean;
  testId: string;
}

/**
 * One line of what a coin carries, as the SDK words it (`coinAssetLines`), on
 * a coin card and in the notice box alike: linked where the SDK gives a link,
 * the full value in `title` where the text shortens it. A line may break
 * anywhere (FORM-CONCEPT, coin cards): a rune name joined by "•" has no break
 * point and would otherwise run out of a 390 px card.
 */
export function Cat21CoinContentLine({ line, asset, testId }: Cat21CoinContentLineProps) {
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
        {line.text}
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
      {line.text}
    </styled.span>
  );
}
