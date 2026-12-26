// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { FeedbackButton } from './feedback-button';

const openInNewTab = vi.hoisted(() => vi.fn());
vi.mock('@app/common/utils/open-in-new-tab', () => ({ openInNewTab }));
vi.mock('@app/common/theme-provider', () => ({ useThemeSwitcher: () => ({ theme: 'light' }) }));

afterEach(cleanup);

it('opens the issues page of this wallet and says what never to send', () => {
  render(<FeedbackButton />);
  const button = screen.getByRole('button');
  expect(button.textContent).toBe('Give feedbackNever send anyone your Secret Key.');
  fireEvent.click(button);
  expect(openInNewTab.mock.calls).toEqual([
    ['https://github.com/ordpool-space/cat21-wallet/issues'],
  ]);
});
