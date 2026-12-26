import { createElement } from 'react';

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { Approver } from '../approver.web';

afterEach(cleanup);

function showRequester(requester: string) {
  const header = createElement(Approver.Header, { title: 'Send' });
  render(createElement(Approver, { requester }, header));
}

describe('the site a request comes from', () => {
  it.each([
    ['https://app.example', 'app.example'],
    ['http://localhost:3000', 'localhost'],
  ])('links %s', (requester, name) => {
    showRequester(requester);
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe(requester);
    expect(link.textContent).toBe(name);
  });

  it.each([
    'javascript:void(0)',
    'JavaScript:void(0)',
    'data:text/plain,a',
    'blob:https://app.example/1',
    'file:///a',
    'app.example',
    'null',
  ])('shows %s as text, without a link', requester => {
    showRequester(requester);
    expect(document.querySelectorAll('a, [href]')).toHaveLength(0);
    expect(screen.getByText(requester)).toBeTruthy();
  });
});
