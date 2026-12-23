// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Sip9Asset } from '@leather.io/models';

import { Sip9Card } from './sip9-card';

/** Kinds of content a collectible names, each at an address outside the wallet. */
const kinds = [
  'image/png',
  'image/svg+xml',
  'video/mp4',
  'audio/mpeg',
  'model/gltf+json',
  'model/gltf-binary',
  '',
] satisfies Sip9Asset['content']['contentType'][];

function collectible(contentType: Sip9Asset['content']['contentType']): Sip9Asset {
  return {
    chain: 'stacks',
    category: 'nft',
    protocol: 'sip9',
    assetId: 'SP000000000000000000002Q6VF78.sample::sample',
    contractId: 'SP000000000000000000002Q6VF78.sample',
    tokenId: 7,
    name: 'Sample #7',
    description: '',
    content: { contentType, contentUrl: 'https://content.example.org/7' },
  };
}

/** Reports every observed tile as in view. */
class InView {
  readonly root = null;
  readonly rootMargin = '';
  readonly thresholds = [0];
  constructor(private readonly report: IntersectionObserverCallback) {}
  observe(target: Element) {
    const area = target.getBoundingClientRect();
    this.report(
      [
        {
          target,
          isIntersecting: true,
          intersectionRatio: 1,
          boundingClientRect: area,
          intersectionRect: area,
          rootBounds: null,
          time: 0,
        },
      ],
      this
    );
  }
  unobserve = vi.fn();
  disconnect = vi.fn();
  takeRecords() {
    return [];
  }
}

beforeEach(() => void vi.stubGlobal('IntersectionObserver', InView));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a collectible whose content lies on another server', () => {
  it.each(kinds)('is its name and a sentence, in the list and on its page, and loads nothing: %j', kind => {
    const asked = vi.fn(() => Promise.reject(new Error('no request expected')));
    vi.stubGlobal('fetch', asked);
    const item = collectible(kind);
    render(<Sip9Card item={item} onSelect={() => undefined} />);
    render(<Sip9Card item={item} />);
    expect(screen.getAllByText('Sample #7')).toHaveLength(2);
    const reason = 'The wallet loads no pictures from other servers';
    expect(screen.getAllByText(reason)).toHaveLength(2);
    expect(document.querySelector('img, video, audio, iframe, [src], [href]')).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it('opens its details on a click', () => {
    const onSelect = vi.fn();
    const item = collectible('image/png');
    render(<Sip9Card item={item} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: /Sample #7/u }));
    expect(onSelect).toHaveBeenCalledWith(item);
  });
});
