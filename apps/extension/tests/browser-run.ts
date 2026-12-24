type Env = Record<string, string | undefined>;

/** Set to 1, it releases one run in the browser on a machine that is no CI runner. */
const RELEASE = 'BROWSER_RUN_RELEASED';

/** Which stack of `ordpool-sdk/e2e` the run works in (`scripts/e2e-slots.mjs`). */
const SLOT = 'E2E_SLOT';

/**
 * What a slot says of its stack, read by the chain specs and by the seed helpers of
 * `ordpool-sdk/e2e` alike: the containers they work in and the ports they ask.
 */
const STACK = [
  'REGTEST_BITCOIND_CONTAINER',
  'REGTEST_ORD_CONTAINER',
  'REGTEST_ORD_STOCK_CONTAINER',
  'E2E_ELECTRS_HOST_PORT',
  'E2E_ORD_HOST_PORT',
  'E2E_ORD_STOCK_HOST_PORT',
];

/** The cat21-indexer backend started beside the stack, for bids and asks. */
const ORDERBOOK = 'E2E_ORDERBOOK_BACKEND_URL';

/** `playwright test --list` only names the tests, and knip only reads the configs. */
function runsNoTest(argv: string[]) {
  return argv.includes('--list') || /[\\/]knip[\\/]bin[\\/]/u.test(argv[1] ?? '');
}

/**
 * Tests run in a browser in CI: many runs share the other machines, and each takes the
 * screen, ports and memory of the rest. Only GitHub's own variable counts as CI, because
 * `CI` alone is also set by hand to keep a tool from asking.
 */
export function assertBrowserRunReleased(env: Env, argv: string[]) {
  if (runsNoTest(argv) || env.GITHUB_ACTIONS === 'true' || env[RELEASE] === '1') return;
  throw new Error(
    `Tests in a browser run in CI. For a run on this machine that was agreed on, set ${RELEASE}=1.`
  );
}

/**
 * Several stacks can run on one machine, so a run names its own. It is the one in slot 0:
 * the wallet's built-in regtest network has the electrs port of that slot.
 */
export function assertStackNamed(env: Env, argv: string[]) {
  if (runsNoTest(argv)) return;
  const missing = [SLOT, ...STACK, ORDERBOOK].filter(name => !env[name]);
  if (missing.length > 0)
    throw new Error(
      `The chain specs work only in a stack started for them. Name it: ${missing.join(', ')}.`
    );
  if (env[SLOT] !== '0')
    throw new Error(`The chain specs work only in the stack of slot 0, not in slot ${env[SLOT]}.`);
}

/** The container a variable names. There is no default: it could be the stack of another run. */
export function namedContainer(env: Env, name: string): string {
  const container = env[name];
  if (!container) throw new Error(`${name} has to name a container of this run's own stack.`);
  return container;
}

/**
 * The address of a service of the run's own stack, by the variable that has its port.
 * There is no default either: without the port it is no address at all.
 */
export function stackAddress(env: Env, name: string): string {
  return `http://localhost:${env[name] || `<${name}>`}`;
}
