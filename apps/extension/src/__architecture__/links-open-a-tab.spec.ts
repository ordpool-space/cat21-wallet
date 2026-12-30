import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

/**
 * A link that leads out of the wallet opens a tab of its own. In the page of
 * the wallet it would be a request of the wallet, to a server that is not in
 * the table (`packages/models/src/network/wallet-servers.ts`).
 */
const repoRoot = join(fileURLToPath(import.meta.url), '../../../../..');

// The packages the extension is built with. `cms` is content of Leather's website.
const packages = [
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

function sourceFiles(root: string) {
  return readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(name => /\.tsx?$/u.test(name))
    .filter(
      name =>
        !/\.(?:spec|stories|native|d|test-utils)\.tsx?$|__mapping__|__architecture__|(?:^|\/)tests\//u.test(
          name
        )
    )
    .map(name => join(root, name));
}

const files = [
  ...sourceFiles(join(repoRoot, 'apps/extension/src')),
  ...packages.flatMap(name => sourceFiles(join(repoRoot, 'packages', name, 'src'))),
];

function visitAll(file: string, visit: (node: ts.Node) => void) {
  const kind = file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    kind
  );
  function walk(node: ts.Node) {
    visit(node);
    ts.forEachChild(node, walk);
  }
  walk(source);
}

interface Link {
  file: string;
  /** The code that names the target. */
  target: string;
  opensOwnTab: boolean;
}

function linksOf(file: string): Link[] {
  const links: Link[] = [];
  function add(target: ts.Node, opensOwnTab: boolean) {
    links.push({
      file: relative(repoRoot, file),
      target: target.getText().replace(/\s+/gu, ' '),
      opensOwnTab,
    });
  }
  visitAll(file, node => {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'href' && node.initializer) {
      const attributes = node.parent.properties.map(property => property.getText());
      const value = ts.isJsxExpression(node.initializer)
        ? node.initializer.expression
        : node.initializer;
      // `TransactionHeader` hands the target to its own link, which is in the list as well.
      const isHandedOn = /^<TransactionHeader\b/u.test(node.parent.parent.getText());
      if (value) add(value, isHandedOn || attributes.includes('target="_blank"'));
    }
    if (ts.isCallExpression(node)) {
      const called = node.expression.getText();
      const [target] = node.arguments;
      if (target && /^(?:openInNewTab|openUrl|window\.open|chrome\.tabs\.create)$/u.test(called))
        add(target, true);
    }
  });
  return links;
}

it('every link out of the wallet opens a tab, except the one that starts the app Ledger Live', () => {
  const links = files
    .flatMap(linksOf)
    // Pages and pictures of the wallet itself.
    .filter(({ target }) => !/chrome\.runtime\.getURL|index\.html#|^`\/assets\//u.test(target));
  expect(links.filter(link => link.opensOwnTab).length).toBeGreaterThan(0);
  expect(links.filter(link => !link.opensOwnTab)).toEqual(
    links.filter(link => link.target === 'LEDGER_LIVE_MANAGER_URL')
  );
  expect(
    readFileSync(
      join(repoRoot, 'apps/extension/src/app/features/ledger/utils/generic-ledger-utils.ts'),
      'utf8'
    )
  ).toContain("LEDGER_LIVE_MANAGER_URL = 'ledgerlive://manager'");
});
