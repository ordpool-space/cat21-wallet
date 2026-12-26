// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { InAppMessageItem } from './in-app-message-item';

afterEach(cleanup);

function showMessage(learnMoreUrl?: string) {
  render(
    <InAppMessageItem
      id="message"
      title="Title"
      text="Text"
      learnMoreUrl={learnMoreUrl}
      purpose="info"
      publishedAt="2026-01-01"
      chainTarget="all"
      dismissible
      onDismiss={() => undefined}
    />
  );
}

describe('the address of a message', () => {
  it('is a link when it is an http or https address', () => {
    showMessage('https://cat21.space/news');
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://cat21.space/news');
    expect(screen.getByRole('link').textContent).toBe('Learn more →');
  });

  it.each(['javascript:void(0)', 'data:text/plain,a', 'cat21.space/news'])(
    'is shown as text when it is %s',
    address => {
      showMessage(address);
      expect(document.querySelectorAll('a, [href]')).toHaveLength(0);
      expect(screen.getByText(address)).toBeTruthy();
    }
  );

  it('is left out when there is none', () => {
    showMessage();
    expect(document.querySelectorAll('a, [href]')).toHaveLength(0);
    expect(document.body.textContent).toBe('TitleText');
  });
});
