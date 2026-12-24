type Env = Record<string, string | undefined>;

/** Set to 1, it releases one run in the browser on a machine that is no CI runner. */
const RELEASE = 'BROWSER_RUN_RELEASED';

/** The containers the chain specs and the seed helpers of `ordpool-sdk/e2e` work in. */
const STACK_CONTAINERS = [
  'E2E_BITCOIND_CONTAINER',
  'REGTEST_BITCOIND_CONTAINER',
  'REGTEST_ORD_CONTAINER',
  'REGTEST_ORD_STOCK_CONTAINER',
];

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

/** Several stacks can run on one machine, so a run names the containers of its own. */
export function assertStackNamed(env: Env, argv: string[]) {
  if (runsNoTest(argv)) return;
  const missing = STACK_CONTAINERS.filter(name => !env[name]);
  if (missing.length === 0) return;
  throw new Error(
    `The chain specs work only in the containers of a stack started for them. Name them: ${missing.join(', ')}.`
  );
}

/** The container a variable names. There is no default: it could be the stack of another run. */
export function namedContainer(env: Env, name: string): string {
  const container = env[name];
  if (!container) throw new Error(`${name} has to name a container of this run's own stack.`);
  return container;
}
