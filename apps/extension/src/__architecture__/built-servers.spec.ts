import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { ownComputerHosts, walletServers } from '@leather.io/models';

import { finishedManifest } from '../../scripts/generate-manifest.js';

/**
 * The policy and the host permissions of the finished manifests against the one
 * table of servers (`packages/models/src/network/wallet-servers.ts`).
 * `check-built-extension.js` compares the manifest of a built package with the
 * generator in turn (`built-extension.spec.ts`).
 */
const extension = fileURLToPath(new URL('../..', import.meta.url));

const builds = ['chromium', 'firefox'].flatMap(browser =>
  ['production', 'development'].flatMap(environment =>
    [false, true].map(isPreview => ({ browser, environment, isPreview }))
  )
);

function directives(policy: string) {
  return new Map(
    policy
      .split(';')
      .map(directive => directive.trim())
      .filter(directive => directive !== '')
      .map(directive => {
        const [name = '', ...sources] = directive.split(' ');
        return [name, sources];
      })
  );
}

function withoutSlash(address: string) {
  return address.replace(/\/$/u, '');
}

describe('the finished manifests', () => {
  it.each(builds)('have a policy that names these servers and no other: %j', build => {
    const { extension_pages: policy } = finishedManifest('6.1.0', build).content_security_policy;
    // A directive that is missing falls back to `default-src 'none'`. With
    // `upgrade-insecure-requests` Firefox asks this computer over https.
    expect(Object.fromEntries(directives(policy))).toEqual({
      'default-src': ["'none'"],
      'connect-src': expect.any(Array),
      'script-src': ["'self'", "'wasm-unsafe-eval'"],
      'style-src': ["'self'", "'unsafe-inline'"],
      'img-src': ["'self'", 'data:'],
      'font-src': ["'self'"],
      'worker-src': ["'self'"],
      'object-src': ["'none'"],
      'frame-src': ["'none'"],
      'manifest-src': ["'none'"],
      'form-action': ["'none'"],
      'base-uri': ["'none'"],
      'frame-ancestors': ["'none'"],
    });
    expect([...(directives(policy).get('connect-src') ?? [])].sort()).toEqual(
      [
        "'self'",
        'https://api.ordpool.space/api/',
        'https://api.ordpool.space/api/v1/historical-price',
        'https://api.ordpool.space/api/v1/prices',
        'wss://api.ordpool.space/api/v1/ws',
        'https://ord.ordpool.space/',
        'https://ord.cat21.space/',
        'https://backend2.cat21.space/',
        'https://mempool.space/testnet/api/',
        'wss://mempool.space/testnet/api/v1/ws',
        'https://mempool.space/testnet4/api/',
        'wss://mempool.space/testnet4/api/v1/ws',
        'https://mempool.space/signet/api/',
        'wss://mempool.space/signet/api/v1/ws',
        'http://localhost:*',
        'ws://localhost:*',
        'http://127.0.0.1:*',
        'ws://127.0.0.1:*',
      ].sort()
    );
  });

  it.each(builds)('take policy and permissions from the table: %j', build => {
    const manifest = finishedManifest('6.1.0', build);
    const remote = walletServers.filter(
      server => !ownComputerHosts.includes(new URL(server.url).hostname)
    );
    const connect = directives(manifest.content_security_policy.extension_pages).get('connect-src');
    const named = (connect ?? []).filter(source => /^(?:https|wss):/u.test(source));
    expect(named.map(withoutSlash)).toEqual(remote.map(server => withoutSlash(server.url)));
    expect(manifest.host_permissions).toEqual([
      ...new Set(remote.map(({ url }) => `https://${new URL(url).hostname}/*`)),
      ...ownComputerHosts.map(host => `http://${host}/*`),
    ]);
  });

  it('are what webpack writes, and nothing of a build changes them', () => {
    /** A webpack file without its comments. */
    function config(file: string) {
      const source = readFileSync(join(extension, 'webpack', file), 'utf8');
      return ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          removeComments: true,
          target: ts.ScriptTarget.ESNext,
        },
      }).outputText;
    }
    const base = config('webpack.config.base.js');
    expect(base).toMatch(
      /new GenerateJsonPlugin\(\s*'manifest\.json',\s*generateManifest\(VERSION\),\s*undefined,\s*2\s*\)/u
    );
    expect(base.match(/manifest/giu)).toHaveLength(4);
    const files = readdirSync(join(extension, 'webpack'));
    for (const file of files) {
      if (file !== 'webpack.config.base.js') expect(config(file)).not.toMatch(/manifest/iu);
      expect(config(file)).not.toMatch(/hooks|processAssets|writeFile/u);
    }
    // Every plugin of a build. None of them writes to a file another one made,
    // but the source maps, which reach scripts and style sheets.
    const plugins = files.flatMap(
      file => config(file).match(/new [\w.]*Plugin\b|new Dotenv\b/gu) ?? []
    );
    expect([...new Set(plugins)].sort()).toEqual([
      'new BundleAnalyzerPlugin',
      'new CopyWebpackPlugin',
      'new Dotenv',
      'new GenerateJsonPlugin',
      'new HtmlWebpackPlugin',
      'new ProgressBarPlugin',
      'new ReactRefreshWebpackPlugin',
      'new TsconfigPathsPlugin',
      'new webpack.DefinePlugin',
      'new webpack.EnvironmentPlugin',
      'new webpack.HotModuleReplacementPlugin',
      'new webpack.IgnorePlugin',
      'new webpack.ProvidePlugin',
      'new webpack.SourceMapDevToolPlugin',
    ]);
    const { scripts } = JSON.parse(readFileSync(join(extension, 'package.json'), 'utf8'));
    expect(scripts.build).toBe('webpack --config webpack/webpack.config.prod.js');
    expect(Object.keys(scripts)).not.toContain('postbuild');
  });
});
