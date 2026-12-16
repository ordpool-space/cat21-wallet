import { describe, expect, it } from 'vitest';

import {
  CAT21_MCP_TOOLS,
  NMH_MAX_MESSAGE_BYTES,
  NmhMessageDecoder,
  encodeNmhMessage,
} from './protocol.js';

describe('NMH framing', () => {
  it('roundtrips a small JSON message', () => {
    const message = { type: 'hello', payload: { greeting: 'hi cat21' } };
    const encoded = encodeNmhMessage(message);

    // Header is 4 bytes little-endian length.
    const length = encoded.readUInt32LE(0);
    expect(length).toBe(encoded.byteLength - 4);

    const decoder = new NmhMessageDecoder();
    const decoded = decoder.feed(encoded);
    expect(decoded).toEqual([message]);
  });

  it('decodes a multi-frame chunk in one feed', () => {
    const a = encodeNmhMessage({ type: 'a' });
    const b = encodeNmhMessage({ type: 'b' });
    const both = Buffer.concat([a, b]);

    const decoder = new NmhMessageDecoder();
    const decoded = decoder.feed(both);
    expect(decoded).toEqual([{ type: 'a' }, { type: 'b' }]);
  });

  it('holds a partial frame across feeds and emits when complete', () => {
    const encoded = encodeNmhMessage({ type: 'split', payload: { n: 42 } });
    const half = Math.floor(encoded.byteLength / 2);
    const first = encoded.subarray(0, half);
    const second = encoded.subarray(half);

    const decoder = new NmhMessageDecoder();
    expect(decoder.feed(first)).toEqual([]);
    expect(decoder.feed(second)).toEqual([{ type: 'split', payload: { n: 42 } }]);
  });

  it('refuses to encode messages over the Chrome NMH size ceiling', () => {
    const big = 'x'.repeat(NMH_MAX_MESSAGE_BYTES);
    expect(() => encodeNmhMessage({ type: 'big', payload: big })).toThrowError(
      /exceeds Chrome limit/
    );
  });

  it('refuses to decode an oversized header', () => {
    // Craft a header that claims a body bigger than the ceiling.
    const evilHeader = Buffer.alloc(4);
    evilHeader.writeUInt32LE(NMH_MAX_MESSAGE_BYTES + 1, 0);

    const decoder = new NmhMessageDecoder();
    expect(() => decoder.feed(evilHeader)).toThrowError(/frame size .* exceeds limit/);
  });

  it('decodes the next frame after one whose body is not JSON', () => {
    const body = Buffer.from('{not json', 'utf8');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.byteLength, 0);
    const decoder = new NmhMessageDecoder();
    expect(() => decoder.feed(Buffer.concat([header, body]))).toThrowError();
    expect(decoder.feed(encodeNmhMessage({ type: 'hello' }))).toEqual([{ type: 'hello' }]);
  });

  it('returns every good frame of a chunk and reports the broken one in between', () => {
    const bad = Buffer.from('{not json', 'utf8');
    const badHeader = Buffer.alloc(4);
    badHeader.writeUInt32LE(bad.byteLength, 0);
    const errors: unknown[] = [];
    const decoder = new NmhMessageDecoder();
    const messages = decoder.feed(
      Buffer.concat([
        encodeNmhMessage({ type: 'first' }),
        badHeader,
        bad,
        encodeNmhMessage({ type: 'last' }),
      ]),
      error => errors.push(error)
    );
    expect(messages).toEqual([{ type: 'first' }, { type: 'last' }]);
    expect(errors).toHaveLength(1);
  });

  it('skips the body of an oversized frame as it arrives, then decodes the next frame', () => {
    // An honest header over the limit: its body follows over several chunks.
    const size = NMH_MAX_MESSAGE_BYTES + 10;
    const header = Buffer.alloc(4);
    header.writeUInt32LE(size, 0);
    const errors: unknown[] = [];
    const decoder = new NmhMessageDecoder();
    function feed(chunk: Buffer) {
      return decoder.feed(chunk, error => errors.push(error));
    }
    expect(feed(Buffer.concat([header, Buffer.alloc(100)]))).toEqual([]);
    expect(feed(Buffer.alloc(size - 100 - 5))).toEqual([]);
    expect(feed(Buffer.concat([Buffer.alloc(5), encodeNmhMessage({ type: 'after' })]))).toEqual([
      { type: 'after' },
    ]);
    expect(errors).toHaveLength(1);
  });

  it('resumes when an oversized body ends inside the next frame header', () => {
    const size = NMH_MAX_MESSAGE_BYTES + 1;
    const header = Buffer.alloc(4);
    header.writeUInt32LE(size, 0);
    const next = encodeNmhMessage({ type: 'next' });
    const errors: unknown[] = [];
    const decoder = new NmhMessageDecoder();
    function feed(chunk: Buffer) {
      return decoder.feed(chunk, error => errors.push(error));
    }
    // The body ends, then two of the next header's four bytes arrive.
    expect(feed(Buffer.concat([header, Buffer.alloc(size), next.subarray(0, 2)]))).toEqual([]);
    expect(feed(next.subarray(2))).toEqual([{ type: 'next' }]);
    expect(errors).toHaveLength(1);
  });
});

// The Anthropic and OpenAI tool APIs refuse an input schema whose top level
// is a oneOf, anyOf or allOf, and a client that cannot register one tool
// loses the whole tool list.
describe('tool input schemas', () => {
  it.each(CAT21_MCP_TOOLS.map(tool => [tool.name, tool.inputSchema] as const))(
    '%s has a plain object schema at the top level',
    (_name, schema) => {
      expect(schema.type).toBe('object');
      expect(Object.keys(schema).filter(key => ['oneOf', 'anyOf', 'allOf'].includes(key))).toEqual(
        []
      );
    }
  );
});
