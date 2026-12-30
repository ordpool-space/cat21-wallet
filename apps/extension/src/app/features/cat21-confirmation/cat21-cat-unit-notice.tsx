import type { ReactNode } from 'react';

import { Flex, styled } from 'leather-styles/jsx';

import { openInNewTab } from '@app/common/utils/open-in-new-tab';

import type { CatUnitItem, CatUnitView } from './cat21-cat-unit.model';
import { Cat21CountedList } from './cat21-counted-list';
import { shownAssetText } from './shown-asset-text';

/** One asset: a link where it has a page, plain text where it has none; a count opens its list. */
function CatUnitItemLine({ item }: { item: CatUnitItem }) {
  const href = item.href;
  if (item.lines) {
    return <Cat21CountedList label={item.label} lines={item.lines} testId="cat21-cat-unit-count" />;
  }
  if (href) {
    return (
      <styled.button
        type="button"
        onClick={() => openInNewTab(href)}
        textStyle="body.02"
        textDecoration="underline"
        cursor="pointer"
        textAlign="left"
        overflowWrap="anywhere"
        data-testid="cat21-cat-unit-item"
      >
        {item.label}
      </styled.button>
    );
  }
  return (
    <styled.span textStyle="body.02" overflowWrap="anywhere" data-testid="cat21-cat-unit-item">
      {item.label}
    </styled.span>
  );
}

interface Cat21CatUnitNoticeProps {
  view: CatUnitView;
  /** The confirmation of what leaves with the coin, under its sentence (`Cat21AssetConsent`). */
  consent?: ReactNode;
  /** Reads the coin again, beside a confirmation for content that could not be checked; else null. */
  onTryAgain: (() => void) | null;
}

/**
 * What sits on the cat UTXO the action moves (`describeCatUnit`): every asset
 * on the cat's sat, each named and linked, or the SDK's sentence for a coin
 * that does not move, with everything on a refused bid's coin named. Shown
 * before Approve; Approve waits while the coin is read and stays held on a
 * refusal (`catUnitHoldsApprove`).
 */
export function Cat21CatUnitNotice({ view, consent, onTryAgain }: Cat21CatUnitNoticeProps) {
  if (view.kind === 'checking') {
    return (
      <styled.p textStyle="body.02" color="ink.text-subdued" data-testid="cat21-cat-unit-checking">
        Checking what sits on the cat’s coin…
      </styled.p>
    );
  }

  if (view.kind === 'confirm') {
    return (
      <Flex
        direction="column"
        gap="space.03"
        p="space.04"
        borderRadius="sm"
        backgroundColor="ink.background-secondary"
        data-testid="cat21-cat-unit-confirm"
      >
        <styled.p textStyle="body.02" overflowWrap="anywhere">
          {shownAssetText(view.message)}
        </styled.p>
        {view.items.length > 0 ? (
          <Flex direction="column" gap="space.01">
            <styled.span textStyle="label.02">On this coin:</styled.span>
            {view.items.map((item, index) => (
              <CatUnitItemLine key={index} item={item} />
            ))}
          </Flex>
        ) : null}
        {onTryAgain ? (
          <styled.button
            type="button"
            onClick={onTryAgain}
            textStyle="label.02"
            textDecoration="underline"
            cursor="pointer"
            alignSelf="flex-start"
            data-testid="cat21-cat-unit-try-again"
          >
            Try again
          </styled.button>
        ) : null}
        {consent}
      </Flex>
    );
  }

  if (view.kind === 'refused') {
    return (
      <Flex
        direction="column"
        gap="space.02"
        p="space.04"
        borderRadius="sm"
        backgroundColor="ink.background-secondary"
        data-testid="cat21-cat-unit-refused"
      >
        <styled.span textStyle="label.01">{view.title}</styled.span>
        <styled.p textStyle="body.02" overflowWrap="anywhere">
          {shownAssetText(view.message)}
        </styled.p>
        {view.items.length > 0 ? (
          <Flex direction="column" gap="space.01" data-testid="cat21-cat-unit-refused-items">
            <styled.span textStyle="label.02">On this coin:</styled.span>
            {view.items.map((item, index) => (
              <CatUnitItemLine key={index} item={item} />
            ))}
          </Flex>
        ) : null}
      </Flex>
    );
  }

  return (
    <Flex direction="column" gap="space.01" data-testid="cat21-cat-unit-moves">
      <styled.span textStyle="label.02">{view.heading}</styled.span>
      {view.items.map((item, index) => (
        <CatUnitItemLine key={index} item={item} />
      ))}
      {consent}
    </Flex>
  );
}
