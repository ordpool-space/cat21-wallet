/**
 * The wallet draws every page itself. The ways named here to turn text into
 * markup or code, to show a frame, to add a script and to open or set an
 * address are used in the listed places alone, and an address computed for an
 * element is checked where it is used.
 *
 * The rules read the syntax tree, so a comment counts for nothing and a line
 * break hides nothing. They cover the extension and every package of the
 * repository it bundles.
 *
 * Not seen: a way under another name (`const open = window.open`), a name put
 * together from parts, attributes handed on as `{...props}`, an address given
 * to one of our own components under another attribute (its own element is
 * checked), a variable that gets another value after its check, `url()` in a
 * style, and code of the packages from npm.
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

const addressAttributes = new Set([
  'href',
  'src',
  'srcSet',
  'poster',
  'xlinkHref',
  'action',
  'formAction',
]);
/** The same ones as `setAttribute` and an assignment name them. */
const addressProperties = new Set([
  ...[...addressAttributes].map(name => name.toLowerCase()),
  'xlink:href',
  'location',
]);

/**
 * The computed addresses in the page that are not checked where they are used,
 * per file, and where they come from. The list may only get shorter.
 */
const uncheckedAddresses: Record<string, { addresses: string[]; from: string }> = {
  'apps/extension/src/app/components/rpc-transaction-request/transaction-header.tsx': {
    addresses: ['href'],
    from: 'a fixed address of each caller',
  },
  'apps/extension/src/app/features/cat21-confirmation/cat21-confirmation-dialog.tsx': {
    addresses: ['catImageSrc'],
    from: 'the picture of a cat the wallet draws',
  },
  'apps/extension/src/app/features/collectibles/components/bns.tsx': {
    addresses: ['src', 'src', 'src'],
    from: 'Stacks NFT media',
  },
  'apps/extension/src/app/features/collectibles/components/collectible-audio.tsx': {
    addresses: ['src'],
    from: 'Stacks NFT media',
  },
  'apps/extension/src/app/features/collectibles/components/collectible-image.tsx': {
    addresses: ['src', 'thumbnailSrc ?? src', 'thumbnailSrc ?? src'],
    from: 'Stacks NFT media',
  },
  'apps/extension/src/app/features/collectibles/components/collectible-video.tsx': {
    addresses: ['src', 'src'],
    from: 'Stacks NFT media',
  },
  'apps/extension/src/app/features/collectibles/components/collectibles-empty.tsx': {
    addresses: ['item.image'],
    from: 'a file of the extension',
  },
  'apps/extension/src/app/features/collectibles/components/sip9-card.tsx': {
    addresses: ['encodeURI(item.content.contentUrl)'],
    from: 'Stacks NFT media',
  },
  'apps/extension/src/app/features/collectibles/components/sip9.tsx': {
    addresses: ['contentUrl', 'contentUrl', 'contentUrl', 'contentUrl'],
    from: 'Stacks NFT media',
  },
  'apps/extension/src/app/features/in-app-messages/components/in-app-message-item.tsx': {
    addresses: ['img'],
    from: 'the picture of a message in the bundled config',
  },
  'apps/extension/src/app/features/rpc-stacks-transaction-request/rpc-transaction-request.layout.tsx':
    { addresses: ['helpUrl'], from: 'a fixed address of each caller' },
  'apps/extension/src/app/pages/cat21-list/cat21-list-page.tsx': {
    addresses: ['imageSrc'],
    from: 'the picture of a cat the wallet draws',
  },
  'apps/extension/src/app/pages/fund/fund.tsx': {
    addresses: ['`${ONRAMPER_WIDGET_HOST}?${params.toString()}`'],
    from: 'the host of the frame, set by the build; the policy lets a frame show Onramper only',
  },
  'apps/extension/src/app/pages/sell/sell.tsx': {
    addresses: ['`${ONRAMPER_WIDGET_HOST}?${params.toString()}`'],
    from: 'as fund.tsx',
  },
  'packages/ui/src/components/avatar/avatar.web.tsx': {
    addresses: ['image'],
    from: 'the picture of a Stacks token',
  },
};

/** The places that open or set an address in code, one each. The list may only get shorter. */
const addressesInCode = {
  'apps/extension/src/app/common/utils/open-in-new-tab.ts': 'window.open, after the check',
  'apps/extension/src/background/popup.ts': 'the window of a request, a page of the extension',
  [providerScript]: 'the provider, a file of the extension',
  'apps/extension/src/shared/workers/index.ts': 'a worker of the extension, named in an enum',
};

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
  if (ts.isJsxAttribute(node) && node.name.getText() === 'as') {
    const value = node.initializer;
    const name = value && ts.isJsxExpression(value) ? value.expression : value;
    return name && ts.isStringLiteralLike(name) ? name.text.toLowerCase() : null;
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

/** What a call calls, `window['open']` as `window.open`. */
function calleeOf(node: ts.CallExpression | ts.NewExpression): string {
  return node.expression
    .getText()
    .replace(/\s+|\?(?=\.)/gu, '')
    .replace(/\[(["'`])(\w+)\1\]/gu, '.$2');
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
    if (/^\s*javascript:/iu.test(text)) broken.push('javascript: address');
  }

  if (ts.isPropertyAccessExpression(node) && /^write(ln)?$/u.test(node.name.text)) {
    if (/(^|\.)(document|doc|contentDocument)$/iu.test(node.expression.getText())) {
      broken.push('document.write');
    }
  }
  if (ts.isIdentifier(node) && node.text === 'Function' && !ts.isTypeReferenceNode(node.parent)) {
    if (!importsAsDefault(node.getSourceFile(), 'Function')) broken.push('Function');
  }
  if (ts.isCallExpression(node) && /(^|\.)set(Timeout|Interval)$/u.test(calleeOf(node))) {
    const first = node.arguments.at(0);
    if (first && (ts.isStringLiteralLike(first) || ts.isTemplateExpression(first))) {
      broken.push('timer with text');
    }
  }

  const element = elementMadeBy(node);
  if (element !== null && frameTags.has(element)) broken.push('frame');
  if (element === 'script') broken.push('script');
  if (opensOrSetsAddress(node)) broken.push('address in code');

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

/** Whether a file imports something under `name`, as an icon does. */
function importsAsDefault(file: ts.SourceFile, name: string): boolean {
  return file.statements.some(
    statement => ts.isImportDeclaration(statement) && statement.importClause?.name?.text === name
  );
}

/** The files a module name of the repository stands for; none for any other. */
function filesOfModule(module: string, path: string): string[] {
  const inExtension = /^@(?:app|shared)\//u.test(module)
    ? join(EXTENSION_ROOT, 'src', module.slice(1))
    : null;
  const inFolder = module.startsWith('.') ? join(dirname(path), module) : null;
  const base = inExtension ?? inFolder;
  if (base) {
    return [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].filter(name => existsSync(name));
  }
  const name = /^@leather\.io\/([\w-]+)$/u.exec(module)?.[1];
  const source = join(REPO_ROOT, 'packages', name ?? '', 'src');
  return name && existsSync(source) ? sourceFiles(source) : [];
}

function parse(path: string, source: string): ts.SourceFile {
  const kind = path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);
}

/** The value of a `const` at the top of a file. */
function valueAtTop(file: ts.SourceFile, name: string): ts.Expression | undefined {
  return file.statements
    .filter(ts.isVariableStatement)
    .filter(({ declarationList }) => declarationList.flags & ts.NodeFlags.Const)
    .flatMap(({ declarationList }) => [...declarationList.declarations])
    .find(declaration => declaration.name.getText() === name)?.initializer;
}

/** Whether a name stands for a picture of the extension or for a constant address. */
function isConstantName(name: string, file: ts.SourceFile): boolean {
  const value = valueAtTop(file, name);
  if (value) return isConstant(value);
  return file.statements.some(statement => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) {
      return false;
    }
    const module = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    if (/\.(png|svg|webp|jpe?g|gif)$/u.test(module)) return clause?.name?.text === name;
    const named = clause?.namedBindings;
    if (!named || !ts.isNamedImports(named)) return false;
    const imported = named.elements.find(element => element.name.text === name);
    if (!imported) return false;
    const exported = (imported.propertyName ?? imported.name).text;
    const values = filesOfModule(module, file.fileName).flatMap(path => {
      const source = readFileSync(path, 'utf8');
      if (!source.includes(`export const ${exported}`)) return [];
      return valueAtTop(parse(path, source), exported) ?? [];
    });
    return values.length === 1 && isConstant(values[0]);
  });
}

function isConstant(node: ts.Expression): boolean {
  if (ts.isStringLiteralLike(node)) return true;
  if (ts.isIdentifier(node)) return isConstantName(node.text, node.getSourceFile());
  if (!ts.isTemplateExpression(node)) return false;
  // The start decides which site an address names.
  if (/^(\/[^/]|https:\/\/[^/]+\/)/u.test(node.head.text)) return true;
  return node.head.text === '' && isConstant(node.templateSpans[0].expression);
}

/** Whether `condition` with the outcome `is` says that `address` passed the check. */
function saysChecked(condition: ts.Expression, address: string, is: boolean): boolean {
  if (ts.isParenthesizedExpression(condition)) {
    return saysChecked(condition.expression, address, is);
  }
  if (ts.isPrefixUnaryExpression(condition)) {
    const isNot = condition.operator === ts.SyntaxKind.ExclamationToken;
    return isNot && saysChecked(condition.operand, address, !is);
  }
  if (ts.isBinaryExpression(condition)) {
    const { left, operatorToken, right } = condition;
    const sides = [left, right].map(side => saysChecked(side, address, is));
    const isAnd = operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    const isOr = operatorToken.kind === ts.SyntaxKind.BarBarToken;
    if (is ? isAnd : isOr) return sides.some(Boolean);
    return (isAnd || isOr) && sides.every(Boolean);
  }
  return (
    is &&
    ts.isCallExpression(condition) &&
    addressChecks.includes(condition.expression.getText()) &&
    condition.arguments.at(0)?.getText() === address
  );
}

function leaves(statement: ts.Statement): boolean {
  const last = ts.isBlock(statement) ? statement.statements.at(-1) : statement;
  return last !== undefined && (ts.isReturnStatement(last) || ts.isThrowStatement(last));
}

/** Whether the code around `node` runs only for an `address` that passed the check. */
function isCheckedAt(node: ts.Node, address: string): boolean {
  const around = node.parent;
  if (!around) return false;
  // Another variable of the same name begins here.
  if (ts.isFunctionLike(around)) {
    const names = around.parameters.map(({ name }) => name.getText());
    if (names.some(name => name.split(/\W+/u).includes(address.split(/\W/u)[0]))) return false;
  }
  if (ts.isBinaryExpression(around) && node === around.right) {
    const isAnd = around.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
    if (isAnd && saysChecked(around.left, address, true)) return true;
  }
  if (ts.isConditionalExpression(around) && node !== around.condition) {
    if (saysChecked(around.condition, address, node === around.whenTrue)) return true;
  }
  if (ts.isIfStatement(around) && node !== around.expression) {
    if (saysChecked(around.expression, address, node === around.thenStatement)) return true;
  }
  if (ts.isBlock(around)) {
    const isLeft = around.statements
      .filter(({ end }) => end <= node.pos)
      .filter(ts.isIfStatement)
      .some(({ expression, thenStatement }) => {
        return leaves(thenStatement) && saysChecked(expression, address, false);
      });
    if (isLeft) return true;
  }
  return isCheckedAt(around, address);
}

/** The parts of an address expression that are neither constant nor checked. */
function uncheckedPartsOf(node: ts.Expression): string[] {
  if (ts.isParenthesizedExpression(node)) return uncheckedPartsOf(node.expression);
  if (ts.isConditionalExpression(node)) {
    return [node.whenTrue, node.whenFalse].flatMap(uncheckedPartsOf);
  }
  if (node.getText() === 'undefined' || isConstant(node)) return [];
  return isCheckedAt(node, node.getText()) ? [] : [node.getText()];
}

/** The computed addresses of a file's elements that are not checked where they are used. */
function uncheckedAddressesIn(file: ts.SourceFile): string[] {
  const unchecked: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isJsxAttribute(node) && addressAttributes.has(node.name.getText())) {
      const value = node.initializer;
      if (value && ts.isJsxExpression(value) && value.expression) {
        unchecked.push(...uncheckedPartsOf(value.expression));
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return unchecked;
}

/** A page of the extension, or a constant address. */
function isOwnAddress(node: ts.Expression | undefined): boolean {
  if (!node) return false;
  if (ts.isCallExpression(node)) return calleeOf(node) === 'chrome.runtime.getURL';
  return isConstant(node);
}

/** Whether a call of `chrome.tabs` or `chrome.windows` names another address than its own. */
function opensForeignPage(node: ts.CallExpression): boolean {
  const options = node.arguments.find(ts.isObjectLiteralExpression);
  if (!options) return true;
  return options.properties.some(property => {
    if (ts.isPropertyAssignment(property)) {
      return property.name.getText() === 'url' && !isOwnAddress(property.initializer);
    }
    return ts.isSpreadAssignment(property) || property.name?.getText() === 'url';
  });
}

/** Whether a block around `node` declares a function of its own under this name. */
function isOwnFunction(node: ts.Node, name: string): boolean {
  for (let around = node.parent; around; around = around.parent) {
    if (!ts.isBlock(around) && !ts.isSourceFile(around)) continue;
    if (around.statements.some(s => ts.isFunctionDeclaration(s) && s.name?.text === name)) {
      return true;
    }
  }
  return false;
}

function opensOrSetsAddress(node: ts.Node): boolean {
  if (ts.isNewExpression(node)) return /(^|\.)(Shared)?Worker$/u.test(calleeOf(node));
  if (ts.isCallExpression(node)) {
    const callee = calleeOf(node);
    if (/^(chrome|browser)\.(tabs\.(create|update)|windows\.create)$/u.test(callee)) {
      return opensForeignPage(node);
    }
    if (/\.setAttribute(NS)?$/u.test(callee)) {
      const [name, value] = node.arguments.slice(-2);
      if (!name || !ts.isStringLiteralLike(name)) return true;
      return addressProperties.has(name.text.toLowerCase()) && !isOwnAddress(value);
    }
    if (callee === 'open' && isOwnFunction(node, 'open')) return false;
    return /^((window|globalThis|self|top|parent)\.)*open$|(^|\.)(window\.open|location\.(assign|replace))$/u.test(
      callee
    );
  }
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) {
    return false;
  }
  const { left } = node;
  if (ts.isIdentifier(left)) return left.text === 'location';
  if (ts.isPropertyAccessExpression(left)) {
    return addressProperties.has(left.name.text.toLowerCase());
  }
  if (!ts.isElementAccessExpression(left)) return false;
  const name = left.argumentExpression;
  return ts.isStringLiteralLike(name) && addressProperties.has(name.text.toLowerCase());
}

function isForeign(address: string): boolean {
  return /^\s*([a-z][a-z\d+.-]*:|\/\/)/iu.test(address) && !address.startsWith('node:');
}

function scan(path: string, source: string): Finding[] {
  const file = parse(path, source);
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

describe('markup, code, frames and addresses', () => {
  it('reads the extension and every package it bundles', () => {
    expect(bundledPackages().length).toBeGreaterThan(0);
    bundledPackages().forEach(path => expect(existsSync(join(path, 'src'))).toBe(true));
    expect(filesRead).toBeGreaterThan(1000);
  });

  it('nothing in them uses one of the named ways to write markup or to evaluate text', () => {
    const ownTests = /^(frame|script|address in code|unchecked address .*)$/su;
    expect(placesOf(rule => !ownTests.test(rule))).toEqual([]);
  });

  it('only the listed pages show a frame, and each of them still does', () => {
    const found = placesOf(rule => rule === 'frame').map(place => place.replace(/:.*$/u, ''));
    expect(found).toEqual(pagesWithFrame);
  });

  it('the only script element is the provider, from the extension itself', () => {
    expect(filesOf('script')).toEqual([providerScript]);
    const source = readFileSync(join(REPO_ROOT, providerScript), 'utf8');
    expect(source.match(/createElement\(\s*'script'/gu)).toHaveLength(1);
    expect(source.match(/\.src\s*=[^;]*/gu)).toEqual([".src = chrome.runtime.getURL('inpage.js')"]);
  });

  it('an address of an element is a constant or checked where it is used, outside the listed places', () => {
    const found = placesOf(rule => rule.startsWith('unchecked address'));
    const listed = Object.entries(uncheckedAddresses).flatMap(([path, { addresses }]) =>
      addresses.map(address => `${path} ${address}`)
    );
    expect(found.map(place => place.replace(/:\d+ unchecked address/u, '')).sort()).toEqual(
      listed.sort()
    );
  });

  it('code opens or sets an address in the listed places alone', () => {
    const found = placesOf(rule => rule === 'address in code');
    expect(found.map(place => place.replace(/:.*$/u, '')).sort()).toEqual(
      Object.keys(addressesInCode).sort()
    );
    const helper = readFileSync(
      join(EXTENSION_ROOT, 'src/app/common/utils/open-in-new-tab.ts'),
      'utf8'
    );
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
    ['Function', 'new Function(a);'],
    ['Function', 'window.Function(a)();'],
    ['Function', 'const make = Function;\nmake(a)();'],
    ['timer with text', "setTimeout('a()', 1);"],
    ['timer with text', 'window.setInterval(`${a}()`, 1);'],
    ['javascript: address', '<a href="javascript:a()" />'],
    ['javascript: address', "const url = ' JavaScript:a()';"],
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
    ['frame', '<Box as="iframe" />'],
    ['frame', "<Box as={'iframe'} />"],
    ['frame', '<object data={a} />'],
    ['frame', '<embed src={a} />'],
    ['unchecked address a', '<a\n  href={a}\n/>'],
    ['unchecked address a', '<img src={a} />'],
    ['unchecked address a', '<p>{isValidUrl(b) && <a href={a} />}</p>'],
    ['unchecked address a', '<video poster={a} />'],
    ['unchecked address a', '<p>{isValidUrl(a) && <b />}<a href={a} /></p>'],
    ['unchecked address a', '<p>{!isValidUrl(a) && <a href={a} />}</p>'],
    ['unchecked address a', '<p>{(isValidUrl(a) || b) && <a href={a} />}</p>'],
    ['unchecked address a', '<p>{isValidUrl(a) ? null : <a href={a} />}</p>'],
    ['unchecked address a', '<a href={isValidUrl(b) ? a : undefined} />'],
    ['unchecked address a', 'function A() { if (!isValidUrl(a)) log(a); return <a href={a} />; }'],
    ['unchecked address a', 'function A() { if (isValidUrl(a)) return; return <a href={a} />; }'],
    ['unchecked address a', '<p>{isValidUrl(a) && list.map(a => <a href={a} />)}</p>'],
    ['unchecked address SOME_URL', '<a href={SOME_URL} />'],
    ['unchecked address SOME_URL', 'const SOME_URL = read();\n<a href={SOME_URL} />;'],
    ['unchecked address SOME_URL', "import { SOME_URL } from 'a-package';\n<a href={SOME_URL} />;"],
    ['unchecked address `${a}/x`', '<a href={`${a}/x`} />'],
    ['unchecked address `https://${a}`', '<a href={`https://${a}`} />'],
    [
      'unchecked address ONRAMPER_WIDGET_HOST',
      "import { ONRAMPER_WIDGET_HOST } from '@shared/environment';\n<a href={ONRAMPER_WIDGET_HOST} />;",
    ],
    ['address in code', 'window.open(a);'],
    ['address in code', 'open(a);'],
    ['address in code', '{ function open() {} } open(a);'],
    ['address in code', 'function open() {} window.open(a);'],
    ['address in code', "window['open'](a);"],
    ['address in code', 'globalThis.window?.open(a);'],
    ['address in code', 'location = a;'],
    ['address in code', "el['href'] = a;"],
    ['address in code', "el.setAttribute('href', a);"],
    ['address in code', "el.setAttributeNS(b, 'xlink:href', a);"],
    ['address in code', 'el.setAttribute(name, a);'],
    ['address in code', 'chrome.tabs.create({ url: a });'],
    ['address in code', 'chrome.tabs.update(1, { url });'],
    ['address in code', 'chrome.windows.create(options);'],
    ['address in code', 'chrome.windows.create({ ...options });'],
    ['address in code', 'new Worker(a);'],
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
      '<p>{b && isValidUrl(a) && <a href={a} />}</p>;',
      '<p>{!isValidUrl(a) || b ? null : <a href={a} />}</p>;',
      '<a href={isValidUrl(a) ? a : undefined} />;',
      'function A() { if (!isValidUrl(a)) { return null; } return <a href={a} />; }',
      "chrome.tabs.create({ url: chrome.runtime.getURL('index.html') });",
      'chrome.tabs.update(1, { active: true }, tab => tab);',
      "el.setAttribute('role', a);",
      'type A = Function;',
      'function b() { function open() {} return { a: open() }; }',
      "const SOME_URL = 'https://host.example';",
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
