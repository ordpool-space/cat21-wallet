// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { MemoryRouter } from 'react-router';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { Tokens } from './tokens';

vi.mock('@app/features/asset-list/token-list', () => ({ TokenList: () => <p>Bitcoin</p> }));
vi.mock('@app/features/trending-tokens/trending-tokens', () => ({ TrendingTokens: () => null }));
vi.mock('./aeusdc-retirement-callout', () => ({ AeusdcRetirementCallout: () => null }));
vi.mock('./tokens-tab-header', () => ({ TokensTabHeader: () => <h2>$0.00</h2> }));

afterEach(cleanup);

it('an account without activity shows its balance and its tokens, and no offer to buy', () => {
  render(<Tokens />, { wrapper: MemoryRouter });
  expect(document.body.textContent).toBe('$0.00Bitcoin');
  expect(screen.queryAllByRole('img')).toEqual([]);
});
