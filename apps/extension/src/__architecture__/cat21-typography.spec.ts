import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The cat21 parts of the wallet carry neither the middle dot nor the em-dash,
 * in copy, comments or specs (HQ FORM-CONCEPT.md and CLAUDE.md: both read as
 * machine-written). The scan covers the cat21 screens and their copy; files
 * outside these folders (Leather's own, the background cat21 code) are not
 * scanned. Strings the SDK renders are the SDK's to keep clean.
 */

const APP = join(fileURLToPath(import.meta.url), '../../app');

/** The folders scanned: every `features/cat21-*` and `pages/cat21-*` (the cat21 screens and their copy). */
function cat21Folders(): string[] {
  return ['features', 'pages'].flatMap(parent =>
    readdirSync(join(APP, parent))
      .filter(name => name.startsWith('cat21-'))
      .map(name => join(APP, parent, name))
  );
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

/** U+00B7 MIDDLE DOT and U+2014 EM DASH, written as escapes so this file passes its own scan. */
const banned = [
  { name: 'middle dot', char: String.fromCharCode(0xb7) },
  { name: 'em-dash', char: String.fromCharCode(0x2014) },
];

/** Every line in the cat21 folders that carries a banned character, as `path:line: name`. */
function bannedTypography(files: readonly string[]): string[] {
  return files.flatMap(path =>
    readFileSync(path, 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        banned
          .filter(({ char }) => line.includes(char))
          .map(({ name }) => `${relative(APP, path)}:${index + 1}: ${name}`)
      )
  );
}

describe('cat21 typography', () => {
  it('scans the cat21 folders it is meant to', () => {
    const folders = cat21Folders().map(dir => relative(APP, dir));
    expect(folders).toContain('features/cat21-confirmation');
    expect(folders).toContain('pages/cat21-confirm');
  });

  it('has no middle dot and no em-dash in any cat21 file', () => {
    expect(bannedTypography(cat21Folders().flatMap(filesUnder))).toEqual([]);
  });
});
