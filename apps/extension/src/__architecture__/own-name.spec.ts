/**
 * The name a person reads in this wallet is "CAT-21 wallet", with this
 * wallet's cat symbol. Every text in the source that carries Leather's name or
 * leads to a page of Leather stands on the exception list, with its reason.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const extensionRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const packagesRoot = resolve(extensionRoot, '../../packages');

const realLeather = 'names the real Leather';
const hostName = 'a host name, no text on a screen';
const stacksReason = 'goes with the Stacks removal';
const linkTarget = 'a link target: the screens that lead there count on their own';
const requestReason = 'names the client in a request, no screen shows it';
const signInReason = "the message Leather's sign-in signs, not used by this wallet";

const notice = 'apps/extension/src/content-scripts/leather-notice.ts';
const onboardingHooks = 'apps/extension/src/app/store/onboarding/onboarding.hooks.ts';
const constants = 'packages/constants/src/index.ts';
const leatherApi = 'packages/services/src/infrastructure/api/leather';

/** [file, how the text starts, why it stays] */
const exceptions: [string, string, string][] = [
  [notice, "CAT-21 wallet speaks Leather's", realLeather],
  [notice, 'CAT-21 wallet: This site is connecting to Leather.', realLeather],
  [notice, 'Both wallets are active right now', realLeather],
  [
    'apps/extension/src/app/features/ledger/flows/bitcoin-tx-signing/use-sign-ledger-descriptor-tx.ts',
    'Leather',
    // Each request registers a policy of its own under this name and signs with
    // it; nothing of it is kept. Another name needs a run on a device first.
    'the name of the policy a Ledger device is asked to register',
  ],
  ['apps/extension/src/shared/stacks-switched-off.ts', 'api.leather.io', hostName],
  [onboardingHooks, 'leather.io', hostName],
  [onboardingHooks, 'app.leather.io', hostName],
  [onboardingHooks, 'app.staging.leather.io', hostName],
  [
    'apps/extension/src/app/store/utils/vault-reducer-migration.ts',
    'VaultReducer generated Leather detected',
    'names a stored state in the log',
  ],
  ['apps/extension/src/app/query/stacks/stacks-client.ts', 'Leather', stacksReason],
  [
    'apps/extension/src/app/features/rpc-stacks-transaction-request/rpc-transaction-request.layout.tsx',
    'https://leather.io/guides',
    stacksReason,
  ],
  [
    'apps/extension/src/app/pages/rpc-stx-transfer-stx/rpc-stx-transfer-stx.tsx',
    'https://leather.io/guides/send-stacks-from-app',
    stacksReason,
  ],
  [
    'apps/extension/src/app/components/fees-row/components/fees-row.layout.tsx',
    'https://leather.gitbook.io/guides/transactions/fees',
    stacksReason,
  ],
  [
    'apps/extension/src/app/features/dialogs/edit-nonce-dialog/edit-nonce-dialog.tsx',
    'https://leather.gitbook.io/guides/transactions/nonces',
    stacksReason,
  ],
  [constants, 'https://leather.gitbook.io/guides', linkTarget],
  [constants, 'https://leather.io/contact', linkTarget],
  [constants, 'https://app.leather.io', linkTarget],
  [constants, 'https://leather.io/learn', linkTarget],
  [constants, 'https://leather.gitbook.io/developers', linkTarget],
  [constants, 'https://earn.leather.io', linkTarget],
  [constants, 'https://staging.api.leather.io', hostName],
  [constants, 'https://api.leather.io', hostName],
  ['packages/query/src/stacks/leather-headers.ts', 'Leather', requestReason],
  [
    'packages/services/src/infrastructure/api/hiro/hiro-stacks-api.client.ts',
    'Leather',
    requestReason,
  ],
  [`${leatherApi}/leather-api.error.ts`, 'Leather API (', "names Leather's API, no wallet name"],
  [`${leatherApi}/leather-auth-api.utils.ts`, 'Sign in to Leather', signInReason],
  [`${leatherApi}/leather-auth-api.utils.ts`, 'Leather', signInReason],
  [
    'packages/services/src/infrastructure/auth/sign-in.utils.ts',
    'Sign in to Leather',
    signInReason,
  ],
  [
    'packages/state/src/swap/strategies/execution-type/build-transaction/build-transaction/build-sbtc-bridge-deposit-tx.ts',
    'Leather',
    stacksReason,
  ],
];

/** The name as a word, and the pages. Lower-case identifiers are no name a person reads. */
function carriesLeathersName(text: string) {
  return /\bLeather\b/u.test(text) || /\bleather\.(?:gitbook\.)?io\b|leatherbtc/iu.test(text);
}

interface SourceText {
  file: string;
  text: string;
}

function parse(file: string) {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, kind);
}

/** The literals, the template texts and the JSX texts of a file, without its module names. */
function textsOf(file: string): string[] {
  const texts: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isImportTypeNode(node)) return;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) return;
    if (
      ts.isStringLiteralLike(node) ||
      ts.isJsxText(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    ) {
      texts.push(node.text.trim().replace(/\s+/gu, ' '));
    }
    ts.forEachChild(node, visit);
  }
  visit(parse(file));
  return texts;
}

function sourceFiles(root: string) {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(name => /\.tsx?$/u.test(name))
    .filter(
      name =>
        !/\.(?:spec|stories|native|d|test-utils)\.tsx?$|__mapping__|__architecture__|\/tests\//u.test(
          name
        )
    )
    .map(name => join(root, name));
}

// `cms` and `tokens` hold content and design values, `cms` is Leather's website.
const shippedPackages = [
  'bitcoin',
  'constants',
  'crypto',
  'features',
  'models',
  'provider',
  'query',
  'rpc',
  'services',
  'state',
  'ui',
  'utils',
];

const extensionFiles = sourceFiles(join(extensionRoot, 'src'));
const allFiles = [
  ...extensionFiles,
  ...shippedPackages.flatMap(name => sourceFiles(join(packagesRoot, name, 'src'))),
];

const found: SourceText[] = allFiles.flatMap(file =>
  textsOf(file)
    .filter(carriesLeathersName)
    .map(text => ({ file: relative(resolve(extensionRoot, '../..'), file), text }))
);

function isExcepted({ file, text }: SourceText) {
  return exceptions.some(([path, start]) => path === file && text.startsWith(start));
}

function fromUi({ moduleSpecifier }: ts.ImportDeclaration | ts.ExportDeclaration) {
  return (
    moduleSpecifier !== undefined &&
    ts.isStringLiteral(moduleSpecifier) &&
    moduleSpecifier.text === '@leather.io/ui'
  );
}

describe('the name a person reads is CAT-21 wallet', () => {
  it('no text carries Leather’s name or a page of Leather, except the listed ones', () => {
    expect(found.filter(entry => !isExcepted(entry))).toEqual([]);
  });

  it('every listed exception still stands in its file', () => {
    const stale = exceptions.filter(
      ([path, start]) => !found.some(({ file, text }) => file === path && text.startsWith(start))
    );
    expect(stale).toEqual([]);
  });

  it('the extension and the packages beside the shared components draw no logo of Leather', () => {
    const ui = join(packagesRoot, 'ui/src/');
    const drawing = allFiles.filter(file => {
      if (file.startsWith(ui)) return false;
      let drawsLogo = false;
      function visit(node: ts.Node) {
        if (ts.isIdentifier(node) && /^Leather\w*Icon$/u.test(node.text)) drawsLogo = true;
        // `Logo` of the shared components is Leather's, whatever name it is taken or passed on by.
        if (
          (ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) &&
          (node.propertyName ?? node.name).text === 'Logo'
        )
          drawsLogo = true;
        // Under a name for the whole package every picture of it can be drawn.
        if (
          (ts.isImportDeclaration(node) &&
            fromUi(node) &&
            node.importClause?.namedBindings !== undefined &&
            ts.isNamespaceImport(node.importClause.namedBindings)) ||
          (ts.isExportDeclaration(node) &&
            fromUi(node) &&
            (node.exportClause === undefined || ts.isNamespaceExport(node.exportClause)))
        )
          drawsLogo = true;
        ts.forEachChild(node, visit);
      }
      visit(parse(file));
      return drawsLogo;
    });
    expect(drawing).toEqual([]);
  });

  it('no shared component draws a logo of Leather, except the unused `Logo`', () => {
    const ui = join(packagesRoot, 'ui/src');
    const naming = sourceFiles(ui)
      .filter(file =>
        /\bLeather\w*Icon\b|\/logo\.web\b|leather-(?:logomark|lettermark)/u.test(
          readFileSync(file, 'utf8')
        )
      )
      .map(file => relative(ui, file));
    expect(naming.sort()).toEqual([
      'components/logo.web.tsx',
      'exports.web.ts',
      'icons/index.web.ts',
      'icons/leather-lettermark-icon.web.tsx',
      'icons/leather-logomark-icon.web.tsx',
    ]);
  });

  it('the page sources carry neither the name nor an address of Leather', () => {
    const html = join(extensionRoot, 'public/html');
    const pages = readdirSync(html).filter(name => name.endsWith('.html'));
    expect(pages).toContain('index.html');
    expect(
      pages.filter(name => carriesLeathersName(readFileSync(join(html, name), 'utf8')))
    ).toEqual([]);
  });
});
