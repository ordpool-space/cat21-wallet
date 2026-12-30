// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Cat21CatUnitNotice } from './cat21-cat-unit-notice';

afterEach(cleanup);

describe('Cat21CatUnitNotice: a refused bid says why before the click', () => {
  it('shows the heading, the SDK sentence and every item on the coin', () => {
    render(
      <Cat21CatUnitNotice
        onTryAgain={null}
        view={{
          kind: 'refused',
          title: 'This coin can’t be traded',
          message:
            'Cat #4021 does not sit on the first sat of this coin. A coin like this cannot be traded for now.',
          items: [
            { label: 'Cat #12', href: null },
            { label: 'Cat #4021', href: null },
          ],
        }}
      />
    );
    const notice = screen.getByTestId('cat21-cat-unit-refused');
    expect(notice.textContent).toBe(
      'This coin can’t be tradedCat #4021 does not sit on the first sat of this coin. A coin like this cannot be traded for now.On this coin:Cat #12Cat #4021'
    );
  });

  it('a refused transfer shows its sentence without an item list', () => {
    render(
      <Cat21CatUnitNotice
        onTryAgain={null}
        view={{
          kind: 'refused',
          title: 'This cat’s coin can’t move',
          message: 'This coin carries Cat #12 and, on another sat, Cat #4021.',
          items: [],
        }}
      />
    );
    expect(screen.getByTestId('cat21-cat-unit-refused').textContent).toBe(
      'This cat’s coin can’t moveThis coin carries Cat #12 and, on another sat, Cat #4021.'
    );
    expect(screen.queryByTestId('cat21-cat-unit-refused-items')).toBeNull();
  });
});

it('shows two assets of the same words as two lines, also when the list changes', () => {
  const unnumbered = { label: 'a cat whose number is not known', href: null };
  function noticeOf(items: { label: string; href: null }[]) {
    return (
      <Cat21CatUnitNotice onTryAgain={null} view={{ kind: 'confirm', message: 'More.', items }} />
    );
  }
  function lines() {
    return screen.getAllByTestId('cat21-cat-unit-item').map(({ textContent }) => textContent);
  }
  const { rerender } = render(noticeOf([{ label: 'Cat #12', href: null }, unnumbered, unnumbered]));
  expect(lines()).toEqual(['Cat #12', unnumbered.label, unnumbered.label]);
  rerender(noticeOf([unnumbered, unnumbered]));
  expect(lines()).toEqual([unnumbered.label, unnumbered.label]);
});
