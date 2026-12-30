// HACK -- Cat21: a local server answers, see below.
import { once } from 'node:events';
import { type Server, createServer } from 'node:http';
import net from 'node:net';

import {
  allBasicConceptsQuery,
  allPostsQuery,
  sbtcConceptsQuery,
  sbtcFaqQuery,
  sbtcPoolsQuery,
} from '.';
import { createCmsClient } from '../client';
import { basicConcepts, faqSection, pools, posts, sbtcConcepts } from './queries.fixtures';
import {
  allBasicConceptsSchema,
  allPostsSchema,
  faqSchema,
  faqSectionSchema,
  postSchema,
  sbtcConceptsSchema,
  sbtcPoolsSchema,
} from './schemas';

// HACK -- Cat21: the client asks a server on this machine, which holds the
// hand-written answers (queries.fixtures.ts), with no token. A connection to
// any other host throws. It checks the schemas and the client, not the queries'
// filters: the server knows a query by its text. Upstream, the live dataset:
// const client = createCmsClient({
//   projectId: '70cnou7r',
//   dataset: 'production',
//   apiVersion: '2025-09-04',
//   token: process.env.SANITY_API_TOKEN,
//   useCdn: true,
// });
const answers = new Map<string | null, unknown>([
  [allPostsQuery, posts],
  [sbtcPoolsQuery, pools],
  [sbtcConceptsQuery, sbtcConcepts],
  [sbtcFaqQuery, faqSection],
  [allBasicConceptsQuery, basicConcepts],
]);

let client: ReturnType<typeof createCmsClient>;
let server: Server;

beforeAll(async () => {
  server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '', 'http://localhost');
    const query = searchParams.get('query');
    const isKnown = pathname === '/v2025-09-04/data/query/production' && answers.has(query);
    response.writeHead(isKnown ? 200 : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify(isKnown ? { result: answers.get(query), ms: 1 } : {}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('No port');

  const connect = net.Socket.prototype.connect;
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (
    this: net.Socket,
    ...args: unknown[]
  ) {
    if (!JSON.stringify(args).includes('"host":"127.0.0.1"'))
      throw new Error('A test asks no host but its own server');
    return Reflect.apply(connect, this, args);
  });

  client = createCmsClient({
    projectId: '70cnou7r',
    dataset: 'production',
    apiVersion: '2025-09-04',
    useCdn: false,
    useProjectHostname: false,
    apiHost: `http://127.0.0.1:${address.port}`,
    maxRetries: 0,
  });
});

afterAll(async () => {
  vi.restoreAllMocks();
  server.close();
  await once(server, 'close');
});

describe('CMS Client Query Validation', () => {
  // HACK -- Cat21: the live dataset is out of reach.
  it('cannot ask a host on the network', async () => {
    const live = client.withConfig({ apiHost: 'https://api.sanity.io', useProjectHostname: true });

    await expect(live.fetch(allPostsQuery)).rejects.toThrow('no host but its own server');
  });

  describe('allPostsQuery', () => {
    it('should return valid post structure', async () => {
      const posts = await client.fetch(allPostsQuery);

      expect(() => allPostsSchema.parse(posts)).not.toThrow();

      expect(Array.isArray(posts)).toBe(true);

      if (posts && posts.length > 0) {
        const post = posts[0];

        expect(() => postSchema.parse(post)).not.toThrow();
      }
    });
  });

  describe('sbtcPoolsQuery', () => {
    it('should return valid SBTC pool structure', async () => {
      const pools = await client.fetch(sbtcPoolsQuery);

      expect(() => sbtcPoolsSchema.parse(pools)).not.toThrow();

      expect(Array.isArray(pools)).toBe(true);
    });
  });

  describe('sbtcConceptsQuery', () => {
    it('should return valid sbtc basic concepts', async () => {
      const concepts = await client.fetch(sbtcConceptsQuery);

      expect(() => sbtcConceptsSchema.parse(concepts)).not.toThrow();

      expect(Object.keys(concepts)).toHaveLength(4);
    });
  });

  describe('sbtcFaqQuery', () => {
    it('should return valid FAQ section structure', async () => {
      const faqSection = await client.fetch(sbtcFaqQuery);

      expect(faqSection).toBeDefined();

      expect(() => faqSectionSchema.parse(faqSection)).not.toThrow();
    });

    it('should validate all FAQs against schema', async () => {
      const faqSection = await client.fetch(sbtcFaqQuery);

      if (faqSection?.faqBuilder && faqSection.faqBuilder.length > 0) {
        faqSection.faqBuilder.forEach((faq: any, index: number) => {
          expect(() => faqSchema.parse(faq)).not.toThrow(
            `FAQ at index ${index} failed schema validation`
          );
        });
      }
    });
  });

  describe('allBasicConceptsQuery', () => {
    it('should return valid basic concept structure', async () => {
      const concepts = await client.fetch(allBasicConceptsQuery);

      expect(() => allBasicConceptsSchema.parse(concepts)).not.toThrow();

      expect(Array.isArray(concepts)).toBe(true);
    });
  });

  describe('sbtcPoolsQuery', () => {
    it('should return valid SBTC pool structure', async () => {
      const pools = await client.fetch(sbtcPoolsQuery);
      expect(() => sbtcPoolsSchema.parse(pools)).not.toThrow();
    });
  });
});
