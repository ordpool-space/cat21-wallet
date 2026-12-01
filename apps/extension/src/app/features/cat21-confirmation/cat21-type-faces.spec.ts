import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { getWebTextVariants } from '@leather.io/tokens';

// The cat21 screens of the extension (FORM-CONCEPT "Three sizes"): every
// `textStyle` they name must be one Panda builds a rule for. Panda emits no
// CSS for an unknown name and no error either, so the text silently falls
// back to what it inherits.
const APP_DIR = join(fileURLToPath(import.meta.url), '../../..');

/** Every directory under `src/app` whose name starts with `cat21`. */
function cat21Dirs(dir: string): string[] {
  return readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry);
    if (!statSync(path).isDirectory()) return [];
    return entry.startsWith('cat21') ? [path] : cat21Dirs(path);
  });
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/u.test(entry) && !/\.spec\.tsx?$/u.test(entry) ? [path] : [];
  });
}

const files = cat21Dirs(APP_DIR).flatMap(sourceFiles);

/**
 * The value written after `prop=` (JSX) or `prop:` (style object): a quoted
 * or template string, or a `{ … }` expression up to its matching brace.
 */
function expressionsOf(source: string, prop: string): string[] {
  const found: string[] = [];
  const pattern = new RegExp(`\\b${prop}\\s*[=:]\\s*`, 'gu');
  for (const match of source.matchAll(pattern)) {
    const at = (match.index ?? 0) + match[0].length;
    const open = source[at];
    if (open === '{') {
      let depth = 0;
      let i = at;
      for (; i < source.length; i += 1) {
        if (source[i] === '{') depth += 1;
        if (source[i] === '}') depth -= 1;
        if (depth === 0) break;
      }
      found.push(source.slice(at, i + 1));
    } else if (open === '"' || open === "'" || open === '`') {
      const close = source.indexOf(open, at + 1);
      found.push(source.slice(at, close + 1));
    }
  }
  return found;
}

/** The string literals in an expression, in order. */
function literalsIn(expression: string): string[] {
  return [...expression.matchAll(/(["'`])((?:(?!\1).)*)\1/gu)].map(m => m[2] ?? '');
}

/** Each text style a file names, every branch of a conditional included. */
function textStylesIn(source: string): string[] {
  return expressionsOf(source, 'textStyle').flatMap(literalsIn);
}

/** Each font-family value a file names, every branch of a conditional included. */
function fontFamiliesIn(source: string): string[] {
  return expressionsOf(source, 'fontFamily').flatMap(literalsIn);
}

describe('cat21 type faces', () => {
  it('reads the cat21 screens (the scan is not empty)', () => {
    expect(files.length).toBeGreaterThan(20);
    expect(files.flatMap(file => textStylesIn(readFileSync(file, 'utf8'))).length).toBeGreaterThan(
      50
    );
  });

  it('names only text styles that @leather.io/tokens defines', () => {
    const defined = new Set(Object.keys(getWebTextVariants()));
    const unknown = files.flatMap(file =>
      textStylesIn(readFileSync(file, 'utf8'))
        .filter(style => !defined.has(style))
        .map(style => `${file.slice(APP_DIR.length + 1)}: ${style}`)
    );
    expect(unknown).toEqual([]);
  });

  it('never sets the generic monospace family alone (Chrome draws it at 13/16 size)', () => {
    const bare = files.flatMap(file =>
      fontFamiliesIn(readFileSync(file, 'utf8'))
        .filter(family => family.trim() === 'monospace')
        .map(family => `${file.slice(APP_DIR.length + 1)}: ${family}`)
    );
    expect(bare).toEqual([]);
  });

  it('finds a text style and a font family in every form they are written', () => {
    expect(textStylesIn(`<styled.span textStyle="mono.02" />`)).toEqual(['mono.02']);
    expect(textStylesIn(`amount: { textStyle: 'body.02' },`)).toEqual(['body.02']);
    expect(textStylesIn(`<P textStyle={big ? 'mono.02' : 'body.02'}>`)).toEqual([
      'mono.02',
      'body.02',
    ]);
    expect(textStylesIn('<P textStyle={`mono.02`}>')).toEqual(['mono.02']);
    expect(fontFamiliesIn(`<styled.span fontFamily="monospace">x</styled.span>`)).toEqual([
      'monospace',
    ]);
    expect(fontFamiliesIn(`<styled.span fontFamily={"monospace"}>`)).toEqual(['monospace']);
    expect(fontFamiliesIn(`css({fontFamily:'monospace'})`)).toEqual(['monospace']);
    expect(fontFamiliesIn(`outpoint: {\n  fontFamily: 'monospace',\n}`)).toEqual(['monospace']);
    expect(fontFamiliesIn(`fontFamily: "'Fira Code', monospace",\n`)).toEqual([
      "'Fira Code', monospace",
    ]);
  });
});
