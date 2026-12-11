import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it } from 'vitest';

import { Favicon } from './favicon.web';

/**
 * The requesting site's icon is not fetched: a favicon service would learn
 * which site the user connects to. The approval screens name the site as text.
 */
describe('Favicon', () => {
  it('renders nothing, so no image is requested', () => {
    expect(
      renderToStaticMarkup(createElement(Favicon, { origin: 'https://cat21.space', size: 32 }))
    ).toBe('');
  });
});
