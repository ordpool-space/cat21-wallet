/**
 * Text fields of the wallet are not spell checked: every page says so on its
 * `html` element, which each field in it inherits, and no element says otherwise.
 *
 * The pages are read as the templates webpack builds them from, the sources as
 * syntax trees, so a comment counts for nothing. `check-built-extension.js`
 * asks the same of the pages of a finished build (built-extension.spec.ts).
 *
 * Not seen: a name put together from parts, and code of the packages from npm.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { saysNoSpellCheck } from '../../scripts/check-built-extension.js';

const EXTENSION_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const REPO_ROOT = join(EXTENSION_ROOT, '../..');
const TEMPLATES = join(EXTENSION_ROOT, 'public/html');

function isName(text: string) {
  return text.toLowerCase() === 'spellcheck';
}

/** Whether a value is `false`, as code or as the text of an attribute. */
function isOff(value: ts.Node | undefined): boolean {
  if (!value) return false;
  if (ts.isJsxExpression(value)) return isOff(value.expression);
  if (ts.isStringLiteralLike(value)) return value.text === 'false';
  return value.kind === ts.SyntaxKind.FalseKeyword;
}

/** Whether the place that names `spellCheck` gives it the value `false`. */
function turnsOff(node: ts.Identifier | ts.StringLiteralLike): boolean {
  const { parent } = node;
  if (ts.isJsxAttribute(parent)) return isOff(parent.initializer);
  if (ts.isPropertyAssignment(parent) && parent.name === node) return isOff(parent.initializer);
  if (ts.isCallExpression(parent) && parent.arguments[0] === node) {
    return /\.setAttribute$/u.test(parent.expression.getText()) && isOff(parent.arguments[1]);
  }
  if (ts.isPropertyAccessExpression(parent) && ts.isBinaryExpression(parent.parent)) {
    const { left, operatorToken, right } = parent.parent;
    return left === parent && operatorToken.kind === ts.SyntaxKind.EqualsToken && isOff(right);
  }
  return false;
}

/** The lines that name `spellCheck` and do not turn it off. */
function linesNotOff(path: string, source: string): number[] {
  const kind = /x$/u.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const lines: number[] = [];
  function visit(node: ts.Node) {
    const isMention =
      ts.isIdentifier(node) || ts.isStringLiteralLike(node)
        ? isName(node.text) && !turnsOff(node)
        : false;
    // Markup in a text is not read, so a text says nothing about it.
    const isInText =
      (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
      !isName(node.text) &&
      /spellcheck/iu.test(node.text);
    if (isMention || isInText) {
      lines.push(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return lines;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return ['node_modules', '__architecture__'].includes(name) ? [] : sourceFiles(path);
    }
    return /\.[cm]?[jt]sx?$/u.test(name) && !/\.(spec|test|stories)\./u.test(name) ? [path] : [];
  });
}

/** The packages of the repository the extension names as its own dependencies. */
function bundledPackages(): string[] {
  const manifest = JSON.parse(readFileSync(join(EXTENSION_ROOT, 'package.json'), 'utf8'));
  const names = Object.keys(manifest.dependencies).filter(name => name.startsWith('@leather.io/'));
  return names.map(name => join(REPO_ROOT, 'packages', name.replace('@leather.io/', '')));
}

describe('the pages of the extension', () => {
  const templates = readdirSync(TEMPLATES).filter(name => name.endsWith('.html'));

  it('are built from the templates in one folder', () => {
    const config = readFileSync(join(EXTENSION_ROOT, 'webpack/webpack.config.base.js'), 'utf8');
    const built = Array.from(
      config.matchAll(
        /template: path\.join\(SRC_ROOT_PATH, '\.\.\/', 'public', 'html', '(.+)'\)/gu
      ),
      ([, name]) => name
    );
    expect(built).toHaveLength(config.split('new HtmlWebpackPlugin(').length - 1);
    expect(templates).toEqual(expect.arrayContaining(built));
    expect(built).toEqual(
      expect.arrayContaining(['action-popup.html', 'index.html', 'popup.html'])
    );
  });

  it.each(templates)('%s says spellcheck="false" for every field in it', name => {
    expect(saysNoSpellCheck(readFileSync(join(TEMPLATES, name), 'utf8'))).toBe(true);
  });

  it.each([
    ['no word of it', '<html><body></body></html>'],
    ['an empty value', '<html spellcheck><body></body></html>'],
    ['the value true', '<html spellcheck="true"><body></body></html>'],
    ['another attribute', '<html data-spellcheck="false"><body></body></html>'],
    ['the attribute in a comment', '<!-- <html spellcheck="false"> --><html></html>'],
    ['the attribute on another element', '<html><body spellcheck="false"></body></html>'],
    ['a field that says otherwise', '<html spellcheck="false"><input spellcheck="true"></html>'],
    [
      'a field with an empty value',
      '<html spellcheck="false"><p contenteditable spellcheck></html>',
    ],
  ])('a page with %s does not', (_what, page) => {
    expect(saysNoSpellCheck(page)).toBe(false);
  });

  it.each([
    '<!doctype html><html class="light" spellcheck="false"><body><input></body></html>',
    '<html class=light spellcheck=false><body><input spellcheck="false"></body></html>',
  ])('%s does', page => {
    expect(saysNoSpellCheck(page)).toBe(true);
  });
});

describe('the sources of the extension and of the packages it bundles', () => {
  it('turn the spell check of no element on', () => {
    const files = [EXTENSION_ROOT, ...bundledPackages()].flatMap(root =>
      sourceFiles(join(root, 'src'))
    );
    expect(files.length).toBeGreaterThan(1000);
    const places = files.flatMap(path =>
      linesNotOff(path, readFileSync(path, 'utf8')).map(
        line => `${relative(REPO_ROOT, path)}:${line}`
      )
    );
    expect(places).toEqual([]);
  });

  it.each([
    '<input spellCheck />',
    '<input spellCheck={true} />',
    '<input spellCheck="true" />',
    '<input spellCheck="" />',
    '<input spellCheck={isOn} />',
    '<div contentEditable spellCheck />',
    '<div contentEditable="plaintext-only" spellCheck={!isOff} />',
    'const props = { spellCheck: true };',
    "const props = { 'spellcheck': 'true' };",
    'const props = { spellCheck };',
    'field.spellcheck = true;',
    "field['spellcheck'] = true;",
    "field.setAttribute('spellcheck', 'true');",
    "field.toggleAttribute('spellcheck');",
    "field.removeAttribute('spellcheck');",
    'const page = `<div spellcheck="${isOn}">`;',
  ])('%s would', source => {
    expect(linesNotOff('a.tsx', source)).toEqual([1]);
  });

  it.each([
    '<input spellCheck={false} />',
    '<div contentEditable spellCheck="false" />',
    'const props = { spellCheck: false };',
    'field.spellcheck = false;',
    "field.setAttribute('spellcheck', 'false');",
    '// <input spellCheck />',
  ])('%s would not', source => {
    expect(linesNotOff('a.tsx', source)).toEqual([]);
  });
});
