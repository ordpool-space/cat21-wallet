/**
 * The wallet draws every page itself: no text becomes markup or code, no frame
 * shows a page the wallet does not list here, and every script it runs is a
 * file of the extension.
 *
 * The rules read the syntax tree, so a comment counts for nothing and a line
 * break hides nothing. They cover the extension and every package of the
 * repository it bundles.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const EXTENSION_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const REPO_ROOT = join(EXTENSION_ROOT, '../..');

const markupNames = new Set([
  'dangerouslySetInnerHTML',
  'innerHTML',
  'outerHTML',
  'srcDoc',
  'srcdoc',
  'insertAdjacentHTML',
  'DOMParser',
  'createContextualFragment',
  'setHTMLUnsafe',
  'parseHTMLUnsafe',
  'createObjectURL',
  'importScripts',
  'eval',
]);

const frameTags = new Set(['iframe', 'frame', 'object', 'embed']);

/** The pages that show a frame. The list may only get shorter. */
const pagesWithFrame = [
  'apps/extension/src/app/pages/fund/fund.tsx',
  'apps/extension/src/app/pages/sell/sell.tsx',
];

/** The one place that adds a script element: the content script adds the provider. */
const providerScript = 'apps/extension/src/content-scripts/content-script.ts';

/** The two checks for an http or https address: the extension's and the one of packages/ui. */
const addressChecks = ['isValidUrl', 'isWebAddress'];

const addressAttributes = new Set(['href', 'src', 'srcSet', 'xlinkHref', 'action', 'formAction']);

/**
 * The files that put a computed address into the page without checking it, and
 * where the address comes from. The list may only get shorter.
 */
const uncheckedAddresses: Record<string, string> = {
  'apps/extension/src/app/components/rpc-transaction-request/transaction-header.tsx':
    'a fixed address of each caller',
  'apps/extension/src/app/features/rpc-stacks-transaction-request/rpc-transaction-request.layout.tsx':
    'a fixed address of each caller',
  'apps/extension/src/app/features/in-app-messages/components/in-app-message-item.tsx':
    'the picture of a message in the bundled config',
  'apps/extension/src/app/features/collectibles/components/collectibles-empty.tsx':
    'a file of the extension',
  'apps/extension/src/app/features/cat21-confirmation/cat21-confirmation-dialog.tsx':
    'the picture of a cat the wallet draws',
  'apps/extension/src/app/pages/cat21-list/cat21-list-page.tsx':
    'the picture of a cat the wallet draws',
  'apps/extension/src/app/features/collectibles/components/bns.tsx': 'Stacks NFT media',
  'apps/extension/src/app/features/collectibles/components/collectible-audio.tsx':
    'Stacks NFT media',
  'apps/extension/src/app/features/collectibles/components/collectible-image.tsx':
    'Stacks NFT media',
  'apps/extension/src/app/features/collectibles/components/collectible-video.tsx':
    'Stacks NFT media',
  'apps/extension/src/app/features/collectibles/components/sip9-card.tsx': 'Stacks NFT media',
  'apps/extension/src/app/features/collectibles/components/sip9.tsx': 'Stacks NFT media',
  'packages/ui/src/components/avatar/avatar.web.tsx': 'the picture of a Stacks token',
};

/** The places that open or set an address in code: the checked window.open and the provider. */
const addressesSetInCode = [
  'apps/extension/src/app/common/utils/open-in-new-tab.ts',
  'apps/extension/src/content-scripts/content-script.ts',
];

interface Finding {
  rule: string;
  line: number;
}

/** The text of a string, or of the fixed parts of a template. */
function textOf(node: ts.Node): string | null {
  if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) {
    return node.text;
  }
  return null;
}

/** The element a piece of code makes: `<x>`, `<styled.x>`, `styled('x')`, `createElement('x')`. */
function elementMadeBy(node: ts.Node): string | null {
  if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
    return node.tagName.getText().replace(/^styled\./u, '');
  }
  if (ts.isPropertyAccessExpression(node) && node.expression.getText() === 'styled') {
    return node.name.text;
  }
  if (ts.isCallExpression(node) && /(^|\.)(styled|createElement|jsxs?)$/u.test(calleeOf(node))) {
    const first = node.arguments.at(0);
    return first && ts.isStringLiteralLike(first) ? first.text.toLowerCase() : null;
  }
  if (ts.isCallExpression(node) && /(^|\.)createElementNS$/u.test(calleeOf(node))) {
    const second = node.arguments.at(1);
    return second && ts.isStringLiteralLike(second) ? second.text.toLowerCase() : null;
  }
  return null;
}

function calleeOf(node: ts.CallExpression): string {
  return node.expression.getText().replace(/\s+/gu, '');
}

function rulesBrokenBy(node: ts.Node): string[] {
  const broken: string[] = [];
  if (ts.isIdentifier(node) && markupNames.has(node.text)) broken.push(node.text);

  const text = textOf(node);
  if (text !== null) {
    if (markupNames.has(text)) broken.push(text);
    if (/data:\s*(text\/html|application\/xhtml)/iu.test(text)) {
      broken.push('data: page');
    }
    if (/^\s*blob:/iu.test(text)) broken.push('blob: page');
    if (/<script|%3cscript/iu.test(text)) broken.push('script');
  }

  if (ts.isPropertyAccessExpression(node) && /^write(ln)?$/u.test(node.name.text)) {
    if (/(^|\.)(document|doc|contentDocument)$/iu.test(node.expression.getText())) {
      broken.push('document.write');
    }
  }
  if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && node.expression) {
    if (/^((window|globalThis|self)\.)?Function$/u.test(node.expression.getText())) {
      broken.push('new Function');
    }
  }

  const element = elementMadeBy(node);
  if (element !== null && frameTags.has(element)) broken.push('frame');
  if (element === 'script') broken.push('script');
  if (setsAddress(node)) broken.push('address in code');

  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    const address = node.arguments.at(0);
    if (!address || !ts.isStringLiteralLike(address) || isForeign(address.text)) {
      broken.push('foreign import');
    }
  }
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
    if (ts.isStringLiteral(node.moduleSpecifier) && isForeign(node.moduleSpecifier.text)) {
      broken.push('foreign import');
    }
  }
  return broken;
}

/** The names a file of the extension exports for a fixed http or https address. */
function fixedAddressesOf(module: string): string[] {
  const path = join(EXTENSION_ROOT, 'src', `${module.replace('@', '')}.ts`);
  if (!/^@(app|shared)\//u.test(module) || !existsSync(path)) return [];
  const source = readFileSync(path, 'utf8');
  return Array.from(source.matchAll(/^export const (\w+) = 'https?:\/\/[^']+';$/gmu), m => m[1]);
}

/** The names under which a file imports a picture or a fixed address of the extension. */
function fixedNamesIn(file: ts.SourceFile): Set<string> {
  return new Set(
    file.statements.flatMap(statement => {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
        return [];
      }
      const module = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (/\.(png|svg|webp|jpe?g|gif)$/u.test(module))
        return clause?.name ? [clause.name.text] : [];
      const named = clause?.namedBindings;
      if (!named || !ts.isNamedImports(named)) return [];
      const addresses = fixedAddressesOf(module);
      return named.elements
        .filter(({ name, propertyName }) => addresses.includes((propertyName ?? name).text))
        .map(({ name }) => name.text);
    })
  );
}

function isConstant(node: ts.Expression, fixedNames: Set<string>): boolean {
  if (ts.isStringLiteralLike(node)) return true;
  if (ts.isIdentifier(node))
    return /^[A-Z][A-Z\d_]+$/u.test(node.text) || fixedNames.has(node.text);
  if (!ts.isTemplateExpression(node)) return false;
  // The start decides which site an address names.
  if (/^(\/[^/]|https:\/\/[^/]+\/)/u.test(node.head.text)) return true;
  return node.head.text === '' && isConstant(node.templateSpans[0].expression, fixedNames);
}

/** Computed addresses of a file's elements that the file does not check itself. */
function uncheckedAddressesIn(file: ts.SourceFile): string[] {
  const fixedNames = fixedNamesIn(file);
  const computed: string[] = [];
  const checked = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && addressChecks.includes(node.expression.getText())) {
      checked.add(node.arguments.at(0)?.getText() ?? '');
    }
    if (ts.isJsxAttribute(node) && addressAttributes.has(node.name.getText())) {
      const value = node.initializer;
      if (value && ts.isJsxExpression(value) && value.expression) {
        if (!isConstant(value.expression, fixedNames)) computed.push(value.expression.getText());
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return computed.filter(address => !checked.has(address));
}

function setsAddress(node: ts.Node): boolean {
  if (ts.isCallExpression(node)) {
    return /(^|\.)(window\.open|location\.(assign|replace))$/u.test(calleeOf(node));
  }
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ts.isPropertyAccessExpression(node.left) &&
    ['href', 'src', 'srcset', 'location'].includes(node.left.name.text)
  );
}

function isForeign(address: string): boolean {
  return /^\s*([a-z][a-z\d+.-]*:|\/\/)/iu.test(address) && !address.startsWith('node:');
}

function scan(path: string, source: string): Finding[] {
  const kind = path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
  const findings: Finding[] = [];
  function visit(node: ts.Node) {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    rulesBrokenBy(node).forEach(rule => findings.push({ rule, line: line + 1 }));
    ts.forEachChild(node, visit);
  }
  visit(file);
  uncheckedAddressesIn(file).forEach(address =>
    findings.push({ rule: `unchecked address ${address}`, line: 0 })
  );
  return findings;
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

const findingsByFile = new Map<string, Finding[]>();
let filesRead = 0;
for (const root of [EXTENSION_ROOT, ...bundledPackages()]) {
  for (const path of sourceFiles(join(root, 'src'))) {
    filesRead += 1;
    const findings = scan(path, readFileSync(path, 'utf8'));
    if (findings.length > 0) findingsByFile.set(relative(REPO_ROOT, path), findings);
  }
}

function placesOf(isRule: (rule: string) => boolean): string[] {
  return Array.from(findingsByFile).flatMap(([path, findings]) =>
    findings.filter(({ rule }) => isRule(rule)).map(({ rule, line }) => `${path}:${line} ${rule}`)
  );
}

function filesOf(rule: string): string[] {
  return Array.from(findingsByFile)
    .filter(([, findings]) => findings.some(finding => finding.rule.startsWith(rule)))
    .map(([path]) => path)
    .sort();
}

describe('no text becomes markup or code', () => {
  it('reads the extension and every package it bundles', () => {
    expect(bundledPackages().length).toBeGreaterThan(0);
    bundledPackages().forEach(path => expect(existsSync(join(path, 'src'))).toBe(true));
    expect(filesRead).toBeGreaterThan(1000);
  });

  it('nothing in them writes markup, evaluates text or builds a page', () => {
    const ownTests = /^(frame|script|address in code|unchecked address .*)$/su;
    expect(placesOf(rule => !ownTests.test(rule))).toEqual([]);
  });

  it('only the listed pages show a frame, and each of them still does', () => {
    expect(filesOf('frame')).toEqual(pagesWithFrame);
  });

  it('the only script element is the provider, from the extension itself', () => {
    expect(filesOf('script')).toEqual([providerScript]);
    const source = readFileSync(join(REPO_ROOT, providerScript), 'utf8');
    expect(source.match(/createElement\(\s*'script'/gu)).toHaveLength(1);
    expect(source.match(/\.src\s*=[^;]*/gu)).toEqual([".src = chrome.runtime.getURL('inpage.js')"]);
  });

  it('a computed address is a constant or its file checks it, outside the listed files', () => {
    expect(filesOf('unchecked address')).toEqual(Object.keys(uncheckedAddresses).sort());
  });

  it('only the checked helper opens an address, and only the provider script sets one', () => {
    expect(filesOf('address in code')).toEqual(addressesSetInCode);
    const helper = readFileSync(join(REPO_ROOT, addressesSetInCode[0]), 'utf8');
    expect(helper).toMatch(/if \(!isValidUrl\(url\)\) return;[^]*window\.open\(url,/u);
  });

  it('the pages of the extension load their scripts from the extension', () => {
    const dir = join(EXTENSION_ROOT, 'public/html');
    const scripts = readdirSync(dir).flatMap(name =>
      Array.from(readFileSync(join(dir, name), 'utf8').matchAll(/<script[^>]*>/giu), m => m[0])
    );
    expect(scripts.length).toBeGreaterThan(0);
    const foreign = scripts.filter(tag => !/\ssrc="(?![a-z][a-z\d+.-]*:|\/\/)[^"]+"/iu.test(tag));
    expect(foreign).toEqual([]);
  });
});

describe('the scan finds', () => {
  it.each([
    ['dangerouslySetInnerHTML', '<p dangerouslySetInnerHTML={{ __html: a }} />'],
    ['dangerouslySetInnerHTML', "const props = { ['dangerouslySetInnerHTML']: a };"],
    ['innerHTML', 'el\n  .innerHTML\n  = a;'],
    ['innerHTML', "el['innerHTML'] = a;"],
    ['outerHTML', 'el.outerHTML = a;'],
    ['srcDoc', '<p srcDoc={a} />'],
    ['srcdoc', "el.setAttribute('srcdoc', a);"],
    ['insertAdjacentHTML', "el.insertAdjacentHTML('beforeend', a);"],
    ['DOMParser', "new DOMParser().parseFromString(a, 'text/html');"],
    ['document.write', 'document\n  .write(a);'],
    ['document.write', 'window.document.writeln(a);'],
    ['createContextualFragment', 'range.createContextualFragment(a);'],
    ['setHTMLUnsafe', 'el.setHTMLUnsafe(a);'],
    ['parseHTMLUnsafe', 'Document.parseHTMLUnsafe(a);'],
    ['eval', 'eval(a);'],
    ['eval', 'globalThis.eval(a);'],
    ['new Function', 'new Function(a);'],
    ['new Function', 'window.Function(a)();'],
    ['data: page', 'const url = `data:text/html,${a}`;'],
    ['data: page', "const url = 'data:text/html;base64,' + a;"],
    ['blob: page', "const url = 'blob:' + a;"],
    ['createObjectURL', 'URL.createObjectURL(a);'],
    ['importScripts', "importScripts('https://host.example/a.js');"],
    ['foreign import', "void import('https://host.example/a.js');"],
    ['foreign import', "void import('//host.example/a.js');"],
    ['foreign import', 'void import(a);'],
    ['foreign import', "import a from 'https://host.example/a.js';"],
    ['script', '<script src={a} />'],
    ['script', '<styled.script src={a} />'],
    ['script', "document.createElement(\n  'SCRIPT'\n);"],
    ['script', 'const page = `<body><script src="${a}"></script>`;'],
    ['frame', '<iframe src={a} />'],
    ['frame', '<styled.iframe\n  src={a}\n/>'],
    ['frame', "const Frame = styled('iframe');"],
    ['frame', 'const Frame = styled.iframe;'],
    ['frame', "document.createElement('iframe');"],
    ['frame', '<object data={a} />'],
    ['frame', '<embed src={a} />'],
    ['unchecked address a', '<a\n  href={a}\n/>'],
    ['unchecked address a', '<img src={a} />'],
    ['unchecked address a', '<p>{isValidUrl(b) && <a href={a} />}</p>'],
    ['unchecked address `${a}/x`', '<a href={`${a}/x`} />'],
    ['unchecked address `https://${a}`', '<a href={`https://${a}`} />'],
    [
      'unchecked address neverSendSecretKeyText',
      "import { neverSendSecretKeyText } from '@shared/issues-page';\n<a href={neverSendSecretKeyText} />;",
    ],
    ['address in code', 'window.open(a);'],
    ['address in code', 'window.location.href = a;'],
    ['address in code', 'location.assign(a);'],
  ])('%s in %j', (rule, code) => {
    expect(scan('sample.tsx', code).map(finding => finding.rule)).toContain(rule);
  });

  it('nothing in comments, in our own images, imports and checked or constant addresses', () => {
    const code = [
      '// el.innerHTML = a; <iframe />',
      '/* eval(a); document.write(a); */',
      "const image = 'data:image/svg+xml;utf8,<svg/>';",
      "void import('./a');",
      "import { b } from '@leather.io/ui';",
      'stream.write(a);',
      '<p>{/* <iframe /> */}</p>;',
      '<p>{isValidUrl(a) && <a href={a} />}</p>;',
      "import { issuesPageUrl as page } from '@shared/issues-page';",
      '<a href={page} />;',
      '<p><a href={SOME_URL} /><a href={`https://host.example/${a}`} /></p>;',
    ].join('\n');
    expect(scan('sample.tsx', code)).toEqual([]);
  });
});

describe('the policy the released extension runs under', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('WALLET_ENVIRONMENT', 'production');
    return () => vi.unstubAllEnvs();
  });

  it('runs scripts of the extension and WebAssembly, nothing else', async () => {
    const { default: generateManifest } = await import('../../scripts/generate-manifest.js');
    const manifest = JSON.parse(JSON.stringify(generateManifest('0.0.0')));
    const policy: string = manifest.content_security_policy.extension_pages;
    const directives = policy
      .split(';')
      .map(part => part.trim().split(/\s+/u))
      .filter(([name]) => name !== '');
    const scriptDirectives = directives.filter(([name]) => name.startsWith('script-src'));
    expect(scriptDirectives).toEqual([['script-src', "'self'", "'wasm-unsafe-eval'"]]);
    expect(directives).toContainEqual(['default-src', "'none'"]);
    expect(directives).toContainEqual(['object-src', "'none'"]);
    expect(directives).toContainEqual(['frame-src', 'https://*.onramper.com']);
  });
});
