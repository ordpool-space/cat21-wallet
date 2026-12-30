/**
 * The manifest names the oldest Chrome the wallet runs in. Every extension API
 * the source names has to be there from that version on, by the `@since` labels
 * of the installed `@types/chrome`.
 *
 * A member counts by its name, wherever the source names one: called, taken
 * apart, given as an option, or declared in a type of our own, because an API
 * handed on under such a type is no `chrome.` call any more. A member without a
 * label counts as old, so a label the types lack is not found here.
 */
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, test } from 'vitest';

import generateManifest from '../../scripts/generate-manifest.js';

const extension = join(dirname(fileURLToPath(import.meta.url)), '../..');
const packages = join(extension, '../../packages');
const types = realpathSync(join(extension, 'node_modules/@types/chrome/index.d.ts'));

/** Newer names the source asks for before it uses them, each with the reason. */
const guarded = new Map<string, string>();

function parse(path: string, text: string) {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

/** The Chrome version of a label; `Infinity` when it names no released one. */
function versionOf(label: string) {
  const version = /chrome (\d+)/iu.exec(label)?.[1];
  if (version !== undefined) return Number(version);
  return /^MV3/u.test(label) ? 88 : Infinity;
}

function nameOf(node: ts.Node) {
  if (
    ts.isModuleDeclaration(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isVariableDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isEnumMember(node) ||
    ts.isPropertySignature(node) ||
    ts.isMethodSignature(node)
  ) {
    return node.name && 'text' in node.name ? node.name.text : undefined;
  }
  return undefined;
}

/** Each name with the oldest version one of its declarations has. */
function versionsByName(declarations: ts.SourceFile) {
  const versions = new Map<string, number>();
  function visit(node: ts.Node) {
    const name = nameOf(node);
    if (name !== undefined) {
      const labels = ts
        .getJSDocTags(node)
        .filter(tag => tag.tagName.text === 'since')
        .map(tag => versionOf(ts.getTextOfJSDocComment(tag.comment) ?? ''));
      const version = labels.length > 0 ? Math.max(...labels) : 0;
      versions.set(name, Math.min(versions.get(name) ?? Infinity, version));
    }
    ts.forEachChild(node, visit);
  }
  visit(declarations);
  return versions;
}

/** Every member a source names, as `path:line name`. */
function membersIn(source: ts.SourceFile) {
  const members: { name: string; line: number }[] = [];
  function add(node: ts.Node | undefined) {
    if (!node || !(ts.isIdentifier(node) || ts.isStringLiteralLike(node))) return;
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    members.push({ name: node.text, line: line + 1 });
  }
  function visit(node: ts.Node) {
    if (ts.isPropertyAccessExpression(node)) add(node.name);
    if (ts.isElementAccessExpression(node)) add(node.argumentExpression);
    if (ts.isBindingElement(node)) add(node.propertyName ?? node.name);
    if (ts.isObjectLiteralElement(node) || ts.isTypeElement(node)) add(node.name);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return members;
}

function sourcesOf(root: string) {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(path => /\.tsx?$/u.test(path) && !/\.(spec|test|d)\.tsx?$/u.test(path))
    .map(path => join(root, path));
}

/** The names in `source` that are newer than `oldest`. */
function newerNames(source: ts.SourceFile, versions: Map<string, number>, oldest: number) {
  return membersIn(source).filter(({ name }) => (versions.get(name) ?? 0) > oldest);
}

const versions = versionsByName(parse(types, readFileSync(types, 'utf8')));

test('the labels of the types are read', () => {
  expect(versions.get('getKeys')).toBe(130);
  expect(versions.get('getContexts')).toBe(116);
  // Not in any released Chrome.
  expect(versions.get('getAvailableCapacity')).toBe(Infinity);
});

test.each([
  ['a call', 'chrome.storage.session.getKeys();'],
  ['an optional call', 'chrome.storage?.session?.getKeys?.();'],
  ['a call by name', "chrome.storage.session['getKeys']();"],
  ['a member taken out', 'const { getKeys: read } = chrome.storage.session;'],
  ['a type of our own', 'interface Area { getKeys(): Promise<string[]> }'],
])('%s is found', (_, text) => {
  expect(newerNames(parse('one.ts', text), versions, 129)).toEqual([{ name: 'getKeys', line: 1 }]);
  expect(newerNames(parse('one.ts', text), versions, 130)).toEqual([]);
});

test('no source names an extension API newer than the oldest Chrome of the manifest', () => {
  const oldest = Number(Reflect.get(generateManifest('1.2.3'), 'minimum_chrome_version'));
  expect(oldest).toBeGreaterThan(0);
  const roots = [
    join(extension, 'src'),
    ...readdirSync(packages).map(name => join(packages, name, 'src')),
  ].filter(root => existsSync(root));
  const files = roots.flatMap(sourcesOf);
  const found = files.flatMap(path =>
    newerNames(parse(path, readFileSync(path, 'utf8')), versions, oldest).map(member => ({
      ...member,
      at: `${relative(extension, path)}:${member.line} ${member.name}`,
    }))
  );
  expect(files.length).toBeGreaterThan(1_000);
  expect(found.filter(({ name }) => !guarded.has(name)).map(({ at }) => at)).toEqual([]);
  expect([...guarded.keys()].filter(name => !found.some(member => member.name === name))).toEqual(
    []
  );
});
