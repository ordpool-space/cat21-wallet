import type {
  AllBasicConceptsQueryResult,
  AllPostsQueryResult,
  SbtcConceptsQueryResult,
  SbtcFaqQueryResult,
  SbtcPoolsQueryResult,
} from '../../generated/types';

/**
 * Hand-written answers for queries.spec.ts, not recorded ones: every value is
 * made up. Their types are the ones Sanity generates from the studio's schema
 * (src/generated/types.ts), so the zod schemas are read against that shape.
 */
const document = {
  _createdAt: '2025-01-01T00:00:00Z',
  _updatedAt: '2025-01-02T00:00:00Z',
  _rev: 'hand-written',
};

const relatedLegacyPost = { slug: { _type: 'slug', current: 'hand-written-post' } } as const;

export const posts: AllPostsQueryResult = [
  {
    ...document,
    _id: 'post-1',
    _type: 'post',
    title: 'Hand-written post',
    slug: { _type: 'slug', current: 'hand-written-post' },
    publishedAt: '2025-01-01T00:00:00Z',
    status: 'published',
    category: 'Bitcoin',
    subcategory: 'Basics',
    website: 'https://example.com',
    platform: 'Extension',
  },
];

export const pools: SbtcPoolsQueryResult = [
  {
    ...document,
    _id: 'pool-1',
    _type: 'sbtcPool',
    id: 'hand-written',
    title: 'Hand-written pool',
    description: 'A pool that does not exist',
    tvl: '1 BTC',
    tvlUsd: '$1',
    minCommitment: '1 BTC',
    minCommitmentUsd: '$1',
    apr: '1%',
    payoutToken: 'NONE',
    url: 'https://example.com',
    logo: { _type: 'image', asset: { _type: 'reference', _ref: 'image-1' } },
  },
];

const concept = { name: 'Hand-written', description: 'A concept', relatedLegacyPost };

export const sbtcConcepts: SbtcConceptsQueryResult = {
  historicalYield: concept,
  minimumCommitment: concept,
  rewardsToken: concept,
  tvl: concept,
};

export const faqSection: SbtcFaqQueryResult = {
  title: 'Hand-written section',
  category: 'sbtc',
  faqBuilder: [
    {
      _id: 'faq-1',
      _type: 'faq',
      question: 'Is this recorded?',
      answer: 'No, hand-written',
      tags: ['sbtc'],
      legacyPost: { _id: 'post-1', ...relatedLegacyPost },
    },
  ],
};

export const basicConcepts: AllBasicConceptsQueryResult = [
  {
    ...document,
    _id: 'concept-1',
    _type: 'basicConcept',
    name: 'Hand-written concept',
    description: 'A concept',
    slug: { _type: 'slug', current: 'hand-written-concept' },
    relatedLegacyPost,
  },
];
