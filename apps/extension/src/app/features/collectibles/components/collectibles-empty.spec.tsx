// @vitest-environment jsdom
import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { CollectiblesEmpty } from './collectibles-empty';

afterEach(cleanup);

it('says that there is no collectible yet, and offers nothing', () => {
  render(<CollectiblesEmpty />, { wrapper: MemoryRouter });
  expect(document.body.textContent).toBe('No collectibles yet');
  expect(screen.queryAllByRole('button')).toEqual([]);
});
