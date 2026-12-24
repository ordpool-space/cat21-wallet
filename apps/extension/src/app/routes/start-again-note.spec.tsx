// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { StartAgainNote } from './start-again-note';

afterEach(cleanup);

describe(StartAgainNote.name, () => {
  it.each([
    [
      { startAgain: 'locked' },
      'The wallet was locked. Check your activity before you start again.',
    ],
    [
      { startAgain: 'reloaded' },
      'This page was loaded again. Check your activity before you start again.',
    ],
    [{ startAgain: 'other' }, ''],
    [{}, ''],
    [null, ''],
  ])('says for %j: %s', (state, text) => {
    const { container } = render(
      <MemoryRouter initialEntries={[{ pathname: '/', state }]}>
        <StartAgainNote />
      </MemoryRouter>
    );
    expect(container.textContent).toBe(text);
  });
});
