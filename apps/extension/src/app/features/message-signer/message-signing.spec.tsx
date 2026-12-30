// @vitest-environment jsdom
import '@tests/unit/jsdom-bytes';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { MessagePreviewBox } from './message-preview-box';
import { MessageSigningHeader } from './message-signing-header';

vi.mock('@app/store/networks/networks.hooks', () => ({
  useCurrentNetworkState: () => ({
    isTestnet: true,
    chain: { stacks: { url: 'https://stacks.test:3999' } },
  }),
}));

afterEach(cleanup);

it('wraps a word that is longer than the box', () => {
  render(<MessagePreviewBox message={'first\nsecond'} />);
  for (const line of ['first', 'second'])
    expect(screen.getByText(line).className).toContain('ov-wrap_anywhere');
});

it('shows spaces and empty lines as they are in the message', () => {
  const { container } = render(<MessagePreviewBox message={'two  spaces\n\n  indented'} />);
  const lines = [...container.querySelectorAll('span')];
  expect(lines.map(line => line.textContent)).toEqual(['two  spaces', '\n', '  indented']);
  for (const line of lines) expect(line.className).toContain('white-space_pre-wrap');
});

it.each([
  ['LF', '\n'],
  ['CR', '\r'],
  ['CR LF', '\r\n'],
  ['line separator', '\u2028'],
  ['paragraph separator', '\u2029'],
])('starts a new line at %s', (_name, lineBreak) => {
  const { container } = render(<MessagePreviewBox message={`1${lineBreak}000`} />);
  const lines = [...container.querySelectorAll('span')];
  expect(lines.map(line => line.textContent)).toEqual(['1', '000']);
});

it('names the site that asks and no server', () => {
  const { container } = render(
    <MessageSigningHeader origin="https://site.test" additionalText=". Signed by bc1q" />
  );
  expect(container.textContent).toBe(
    'Sign messageRequested by https://site.test (site.test). Signed by bc1q'
  );
});
