import webpack from 'webpack';

import { config } from './webpack.config.base.js';

// HACK -- Cat21 (audit C1): the production build carries no Sentry
// plugin. CAT-21 wallet ships zero telemetry per PRIVACY-POLICY.md;
// the build uploads no source maps and attaches no `release`
// identifier to any Sentry org, and it reads no SENTRY_AUTH_TOKEN.
config.mode = 'production';

config.optimization = {
  ...config.optimization,
  minimize: false,
  moduleIds: 'deterministic',
  splitChunks: {
    maxSize: process.env.TARGET_BROWSER === 'firefox' ? 3500000 : undefined,
    chunks(chunk) {
      return chunk.name === 'index';
    },
    hidePathInfo: false,
    minSize: 10000,
    maxAsyncRequests: Infinity,
    maxInitialRequests: Infinity,
  },
};

config.plugins = [
  ...config.plugins,
  new webpack.SourceMapDevToolPlugin({
    // These entry points are excuted in an app's context. If we generate source
    // maps for them, the browser attempts to load them from the inaccessible
    // `chrome-extension://` protocol, throwing console errors. To prevent
    // these, we do not generate source maps for these files. Otherwise, these
    // `SourceMapDevToolPlugin` options emulate the `devtool: source-map` config
    exclude: [/inpage/, /content\-script/, /browser\-polyfill/],
    filename: '[file].map',
  }),
  // HACK -- Cat21 (audit C1): upstream Leather registers
  // sentryWebpackPlugin here (`org: 'trust-machines', project:
  // 'leather'`); this build does not, and uploads no source maps or
  // release identifiers to any third party.
];

config.devtool = false;

export default config;
