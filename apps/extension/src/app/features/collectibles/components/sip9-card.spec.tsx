// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Sip9Asset, Sip9ContentType } from '@leather.io/models';

import { Sip9Card } from './sip9-card';

// A card shows its content once it is in view; jsdom has no layout to tell.
vi.mock('react-intersection-observer', () => ({
  useInView: () => ({ ref: () => undefined, inView: true }),
}));

afterEach(cleanup);

function assetOf(contentType: Sip9ContentType): Sip9Asset {
  return {
    chain: 'stacks',
    category: 'nft',
    protocol: 'sip9',
    assetId: 'SP000000000000000000002Q6VF78.nft::nft',
    contractId: 'SP000000000000000000002Q6VF78.nft',
    tokenId: 1,
    name: 'A model',
    description: '',
    content: { contentType, contentUrl: 'https://nft.example/"model' },
  };
}

/** Every element that would load something from another address. */
function loaded() {
  return Array.from(document.querySelectorAll('[src], [href], iframe'));
}

describe('a Stacks NFT that is a 3D model', () => {
  it.each<Sip9ContentType>(['model/gltf+json', 'model/gltf-binary'])(
    'shows the placeholder for %s and loads nothing, in the list and on its page',
    contentType => {
      render(<Sip9Card item={assetOf(contentType)} onSelect={() => undefined} />);
      render(<Sip9Card item={assetOf(contentType)} />);
      expect(screen.getAllByText('Image currently unavailable')).toHaveLength(2);
      expect(loaded()).toEqual([]);
    }
  );

  it('still shows an image', () => {
    render(<Sip9Card item={assetOf('image/png')} />);
    expect(screen.getByAltText('A model').getAttribute('src')).toBe('https://nft.example/"model');
  });
});
