import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import {
  bitcoinNetworks,
  defaultNetworksKeyedById,
  isListedServer,
  ownComputerHosts,
  requireServerFor,
  serverFor,
  walletServers,
} from '@leather.io/models';

const repoRoot = join(__dirname, '../../../..');
const tableFile = 'packages/models/src/network/wallet-servers.ts';

/** The product code of the extension and of the packages it is built from; no spec, no test data. */
function productFiles(): string[] {
  const folders = [
    'apps/extension/src',
    ...readdirSync(join(repoRoot, 'packages')).map(name => `packages/${name}/src`),
  ];
  return folders
    .flatMap(folder => {
      try {
        return readdirSync(join(repoRoot, folder), { recursive: true, encoding: 'utf8' }).map(
          file => `${folder}/${file}`
        );
      } catch {
        return [];
      }
    })
    .filter(file => /\.(?:tsx?|jsx?)$/u.test(file))
    .filter(
      file => !/\.(?:spec|test|stories|native|fixtures)\.|\/(?:tests|__[a-z]+__)\//u.test(file)
    );
}

/** The addresses in the strings of a file, comments left out: `<file> <address>`. */
function addressesIn(file: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(join(repoRoot, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  );
  const found = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) {
      for (const [address] of node.text.matchAll(/\b(?:https?|wss?):\/\/[^\s"'<>)]*/gu))
        found.add(`${relative('.', file)} ${address}`);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return Array.from(found);
}

/** The namespace of an SVG picture has the form of an address and is asked by nobody. */
const svgNamespace = 'http://www.w3.org/2000/svg';

/** Pages a click opens in a tab, or a link a site is told about. The wallet asks none of them. */
const linksThatOpenATab = [
  'apps/extension/src/app/components/fees-row/components/fees-row.layout.tsx https://leather.gitbook.io/guides/transactions/fees',
  'apps/extension/src/app/components/generic-error/generic-error.layout.tsx https://wallet.hiro.so/wallet-faq/where-can-i-find-support-for-the-stacks-wallet',
  'apps/extension/src/app/features/dialogs/edit-nonce-dialog/edit-nonce-dialog.tsx https://leather.gitbook.io/guides/transactions/nonces',
  'apps/extension/src/app/features/dialogs/taproot-utxo-warning-dialog/taproot-utxo-warning-dialog.tsx https://github.com/ordpool-space/cat21-wallet/issues',
  'apps/extension/src/app/features/ledger/generic-steps/unsupported-browser/unsupported-browser.layout.tsx https://www.google.com/chrome/',
  'apps/extension/src/app/features/ledger/generic-steps/unsupported-browser/unsupported-browser.layout.tsx https://brave.com/download/',
  'apps/extension/src/app/features/rpc-stacks-transaction-request/rpc-transaction-request.layout.tsx https://leather.io/guides',
  'apps/extension/src/app/features/stacks-message-signer/components/message-signing-disclaimer.tsx https://docs.hiro.so/build-apps/message-signing',
  'apps/extension/src/app/pages/network/components/network-form.tsx https://github.com/blockstack/stacks-blockchain-api',
  'apps/extension/src/app/pages/network/components/network-form.tsx https://github.com/Blockstream/esplora/blob/master/API.md',
  'apps/extension/src/app/pages/rpc-stx-transfer-stx/rpc-stx-transfer-stx.tsx https://leather.io/guides/send-stacks-from-app',
  'apps/extension/src/app/pages/settings/menu-buttons.tsx https://cat21.space',
  'apps/extension/src/background/messaging/rpc-methods/supported-methods.ts https://github.com/ordpool-space/cat21-wallet/blob/main/INTEGRATION-ORDPOOL-SDK.md',
  'apps/extension/src/background/messaging/rpc-methods/supported-methods.ts https://btckit.org/docs/requests/getaddresses',
  'apps/extension/src/shared/issues-page.ts https://github.com/ordpool-space/cat21-wallet/issues',
  'packages/cms/src/client/learn-section.ts https://app.leather.io/support',
  'packages/constants/src/index.ts https://explorer.hiro.so',
  'packages/constants/src/index.ts https://mempool.space',
  'packages/constants/src/index.ts https://ordpool.space',
  'packages/constants/src/index.ts https://cat21.space',
  'packages/constants/src/index.ts https://ord.io',
  'packages/constants/src/index.ts https://bns.one/',
  'packages/constants/src/index.ts https://app.stacks.co/reclaim?depositTxId=',
  'packages/constants/src/index.ts https://bitcoinfees.earn.com/',
  'packages/constants/src/index.ts https://leather.gitbook.io/guides/transactions/fees',
  'packages/constants/src/index.ts https://leather.io/contact',
  'packages/constants/src/index.ts https://app.leather.io',
  'packages/constants/src/index.ts https://btc.us/',
  'packages/constants/src/index.ts https://leather.io/learn',
  'packages/constants/src/index.ts https://leather.gitbook.io/developers',
  'packages/constants/src/index.ts https://earn.leather.io',
  'packages/constants/src/index.ts https://chromewebstore.google.com/detail/leather/ldinpeekobnhjjdofggfgjlcehhmanlj?hl=en',
  'packages/constants/src/index.ts https://alexgo.io/',
  'packages/constants/src/index.ts https://www.zestprotocol.com/',
  'packages/constants/src/index.ts https://app.arkadiko.finance/',
  'packages/constants/src/index.ts https://www.granite.world/',
  'packages/constants/src/index.ts https://www.hermetica.fi/',
  'packages/constants/src/index.ts https://app.bitflow.finance/',
  'packages/constants/src/index.ts https://www.velar.co/',
  'packages/features/src/activity/activity-links.ts http://localhost:8000/txid/',
  'packages/provider/src/add-leather-to-providers.ts https://ordpool.space',
];

/** Servers in upstream code no screen of the wallet runs. The table does not name them, so the
 * guard and the policy refuse them; each goes with the code around it. */
const leftoversTheGuardRefuses = [
  'apps/extension/src/app/pages/network/components/network-form-fields.tsx https://api.hiro.so',
  'apps/extension/src/app/pages/network/components/network-form-fields.tsx https://api.testnet.hiro.so',
  'packages/constants/src/index.ts https://gamma.io',
  'packages/constants/src/index.ts https://leather.quicknode-ipfs.com/ipfs/',
  'packages/constants/src/index.ts https://staging.api.leather.io',
  'packages/constants/src/index.ts https://api.leather.io',
  'packages/models/src/network/network.model.ts https://api.hiro.so',
  'packages/models/src/network/network.model.ts https://api.testnet.hiro.so',
  'packages/models/src/network/network.model.ts https://api.nakamoto.testnet.hiro.so',
  'packages/models/src/network/network.model.ts https://api.hiro.so/extended/v1',
  'packages/models/src/network/network.model.ts https://api.testnet.hiro.so/extended',
  'packages/models/src/network/network.model.ts https://api.bnsv2.com',
  'packages/models/src/network/network.model.ts https://sbtc-emily.com',
  'packages/models/src/network/network.model.ts https://beta.sbtc-emily.com',
  'packages/query/src/bitcoin/balance/btc-blockbook-utxos.ts https://leather-bitcoin-balances.wallet-6d1.workers.dev/{network}/{descriptor}',
  'packages/query/src/bitcoin/clients/bitcoin-client.ts https://api.blockcypher.com/v1/btc/',
  'packages/query/src/common/market-data/vendors/binance-market-data.query.ts https://api1.binance.com/api/v3/ticker/price?symbol=',
  'packages/query/src/common/market-data/vendors/coingecko-market-data.query.ts https://api.coingecko.com/api/v3/simple/price?ids=',
  'packages/services/src/infrastructure/api/bitflow/bitflow-bff-api.client.ts https://bff.bitflowapis.finance',
  'packages/services/src/infrastructure/api/bns-v2/bns-v2-api.client.ts https://api.bnsv2.com',
];

/** Stacks servers of a local test chain, in the same upstream code. */
const onThisComputer = [
  'packages/models/src/network/network.model.ts http://localhost:3031',
  'packages/models/src/network/network.model.ts http://localhost:3999',
];

const purposes = Array.from(new Set(walletServers.map(server => server.purpose)));

describe('the table of servers', () => {
  it('names each server, what it is asked for and on which networks', () => {
    expect(
      walletServers.map(({ purpose, url, networks }) => `${purpose} ${url} ${networks.join(' ')}`)
    ).toEqual([
      'price https://api.ordpool.space/api/v1/prices mainnet testnet3 testnet4 signet regtest',
      'price-history https://api.ordpool.space/api/v1/historical-price mainnet testnet3 testnet4 signet regtest',
      'bitcoin-api https://api.ordpool.space/api mainnet',
      'transaction-socket wss://api.ordpool.space/api/v1/ws mainnet',
      'ord https://ord.ordpool.space mainnet',
      'cat21-ord https://ord.cat21.space mainnet',
      'orderbook https://backend2.cat21.space mainnet',
      'bitcoin-api https://mempool.space/testnet/api testnet3',
      'transaction-socket wss://mempool.space/testnet/api/v1/ws testnet3',
      'bitcoin-api https://mempool.space/testnet4/api testnet4',
      'transaction-socket wss://mempool.space/testnet4/api/v1/ws testnet4',
      'bitcoin-api https://mempool.space/signet/api signet',
      'transaction-socket wss://mempool.space/signet/api/v1/ws signet',
      'bitcoin-api http://localhost:3011 regtest',
      'transaction-socket ws://localhost:3011/v1/ws regtest',
      'ord http://localhost:8081 regtest',
      'cat21-ord http://localhost:8080 regtest',
      'orderbook http://localhost:3333 regtest',
    ]);
  });

  it('has one server at most for a purpose on a network', () => {
    for (const network of bitcoinNetworks) {
      for (const purpose of purposes) {
        const servers = walletServers.filter(
          server => server.purpose === purpose && server.networks.includes(network)
        );
        expect(`${network} ${purpose} ${servers.length <= 1}`).toBe(`${network} ${purpose} true`);
        expect(serverFor(purpose, network)).toBe(servers[0]?.url ?? null);
      }
    }
  });

  it.each(['testnet3', 'testnet4', 'signet', 'testnet'] as const)(
    'has no server for cats, content, asks and bids on %s',
    network => {
      for (const [purpose, text] of [
        ['ord', `no ord server for ${network}`],
        ['cat21-ord', 'Cats are not listed on this network.'],
        ['orderbook', 'There is no orderbook on this network.'],
      ] as const) {
        expect(serverFor(purpose, network)).toBeNull();
        expect(() => requireServerFor(purpose, network)).toThrow(new Error(text));
      }
    }
  );

  it('has a server for every other purpose on every network, so no caller fails for lack of one', () => {
    for (const network of bitcoinNetworks) {
      for (const purpose of [
        'price',
        'price-history',
        'bitcoin-api',
        'transaction-socket',
      ] as const) {
        expect(`${network} ${purpose} ${serverFor(purpose, network) !== null}`).toBe(
          `${network} ${purpose} true`
        );
      }
    }
  });

  it('gives every built-in network its bitcoin API and the socket below it', () => {
    for (const { id, chain } of Object.values(defaultNetworksKeyedById)) {
      const { bitcoinNetwork, bitcoinUrl } = chain.bitcoin;
      expect(`${id} ${bitcoinUrl}`).toBe(`${id} ${serverFor('bitcoin-api', bitcoinNetwork)}`);
      expect(`${id} ${serverFor('transaction-socket', bitcoinNetwork)}`).toBe(
        `${id} ${bitcoinUrl.replace(/^http/u, 'ws')}/v1/ws`
      );
    }
  });

  it.each([
    'https://api.ordpool.space/api',
    'https://api.ordpool.space/api/address/bc1q/utxo',
    'https://api.ordpool.space/api/v1/fees/precise',
    'https://api.ordpool.space/api/v1/historical-price?currency=USD&timestamp=1766480000',
    'https://ord.ordpool.space/output/ab:0',
    'https://ord.cat21.space/address/bc1q',
    'https://backend2.cat21.space/api/v1/asks',
    'https://mempool.space/testnet/api/address/tb1q/txs',
    'https://mempool.space/testnet4/api/address/tb1q/txs',
    'https://mempool.space/signet/api/address/tb1q/txs',
    'wss://api.ordpool.space/api/v1/ws',
    'wss://mempool.space/signet/api/v1/ws',
  ])('lets a listed host and path pass: %s', url => {
    expect(isListedServer(url)).toBe(true);
  });

  it.each([
    'https://example.org/',
    'https://api.ordpool.space.example.org/api/address/bc1q',
    'https://sub.api.ordpool.space/api/address/bc1q',
    'https://ordpool.space/api/address/bc1q',
    'http://api.ordpool.space/api/address/bc1q',
    'https://api.ordpool.space:8443/api/address/bc1q',
    'https://api.ordpool.space@example.org/api',
    'https://api.ordpool.space/apis',
    'https://api.ordpool.space/',
    'wss://api.ordpool.space/api',
    'https://mempool.space/api/address/bc1q',
    'https://mempool.space/testnet4/../api/address/bc1q',
    'https://mempool.space/testnet4/api/%2e%2e/%2e%2e/api/address/bc1q',
    'http://mempool.space/testnet4/api/address/tb1q',
    'http://localhost.example.org/',
    'http://localhost@example.org/',
    'https://localhost:3011/',
    'http://[::1]:3011/',
    'ftp://localhost/',
    'address/bc1q',
    '',
  ])('refuses another host, path or protocol: %s', url => {
    expect(isListedServer(url)).toBe(false);
  });

  it('lets this computer pass on every port, over http and ws', () => {
    expect(ownComputerHosts).toEqual(['localhost', '127.0.0.1']);
    for (const url of ['http://localhost:3999/api', 'http://127.0.0.1/x', 'ws://localhost:1/ws']) {
      expect(isListedServer(url)).toBe(true);
    }
  });

  it('is the only product code that writes the address of a server', () => {
    const elsewhere = productFiles()
      .filter(file => file !== tableFile)
      .flatMap(addressesIn)
      .filter(address => !address.endsWith(` ${svgNamespace}`));
    expect(elsewhere.toSorted()).toEqual(
      [...linksThatOpenATab, ...leftoversTheGuardRefuses, ...onThisComputer].toSorted()
    );
  });

  it('names no address the wallet could ask among those left over', () => {
    for (const entry of leftoversTheGuardRefuses) {
      expect(`${entry} ${isListedServer(entry.split(' ')[1])}`).toBe(`${entry} false`);
    }
  });
});
