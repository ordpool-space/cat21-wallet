#!/usr/bin/env node
/**
 * Fails when a spec file is run by no workflow, outside a fixed list.
 *
 * A spec nobody runs protects nothing: it turns red without anyone noticing.
 * The script takes every `*.spec.*` and `*.test.*` file of the repo and asks
 * the test runners themselves which of them the workflows run:
 *   - only a workflow that starts on its own counts (push, pull request, merge
 *     queue, schedule), with branch and path filters that main and a file of the
 *     repo pass; a manual or reusable one does not;
 *   - `pnpm test:unit` runs `vitest run` in every workspace that has a
 *     `test:unit` script, so `vitest list` answers per workspace;
 *   - `playwright test <args>` is asked again with the same arguments and
 *     `--list`;
 *   - a file whose tests are all skipped is not run. One that holds nothing but
 *     `todo` tests is a plan and needs no entry.
 * A test command in a form the script does not know, one behind an `if:` of its
 * step, its job or a job it needs, and a title filter in a runner's config fail
 * it: what cannot be read is not known to run.
 *
 * Exceptions: scripts/idle-specs-exceptions.txt, one per line,
 *   <path>|<full title "describe > test", or * for the whole file>|<reason>
 * An entry fails the script when its file is gone and when its file or title is
 * run. The list only shrinks: an entry that the list of the base commit does not
 * hold fails too, and so does a base that cannot be read. A base without this
 * script has no list to compare with.
 *
 * Needs built packages (the vitest configs import one).
 * Usage: node scripts/check-idle-specs.mjs [--base <commit>], origin/main by default
 *        node scripts/check-idle-specs.mjs --self-test
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const REASONS = ['stacks', 'ui', 'plan', 'not a test', 'goes with apps/web'];

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const listFile = 'scripts/idle-specs-exceptions.txt';
const scriptFile = 'scripts/check-idle-specs.mjs';
const specFile = /\.(spec|test)\.[cm]?[jt]sx?$/u;
const automaticTriggers = ['push', 'pull_request', 'merge_group', 'schedule'];
const knownTriggers = [...automaticTriggers, 'workflow_dispatch', 'workflow_call'];
const testCommand =
  /\b(playwright test|vitest|test:[a-z]\S*|(?:pnpm|turbo|turbo run|npm run) test)(?=\s|$)/u;

const indentOf = line => line.length - line.trimStart().length;

/** The lines of the block that `lines[at]` opens: deeper ones, up to its next sibling. */
function blockAt(lines, at) {
  let end = at + 1;
  while (end < lines.length && (!lines[end].trim() || indentOf(lines[end]) > indentOf(lines[at])))
    end += 1;
  return lines.slice(at + 1, end);
}

/** The line that opens the block around `lines[at]`. */
function parentOf(lines, at) {
  let i = at - 1;
  while (i >= 0 && (!lines[i].trim() || indentOf(lines[i]) >= indentOf(lines[at]))) i -= 1;
  return i;
}

/** A list in YAML, `[a, b]`, `a` or one `- a` per line, without its quotes. */
function listAt(lines, at) {
  const inline = lines[at].replace(/^[^:]*:/u, '').trim();
  const items = inline
    ? inline.replace(/^\[|\]$/gu, '').split(',')
    : blockAt(lines, at)
        .filter(line => line.trim())
        .map(line => line.trim().replace(/^- /u, ''));
  return items.map(item => item.trim().replace(/^(["'])(.*)\1$/u, '$2')).filter(Boolean);
}

/** A workflow filter pattern: `*` stops at a slash, `**` does not. */
function patternOf(glob) {
  if (/[?+[\]]/u.test(glob)) throw new Error(`unknown filter pattern ${glob}`);
  const source = glob
    .split(/(\*\*\/|\*\*|\*)/u)
    .map(
      part =>
        ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*' })[part] ??
        part.replace(/[\\^$.()|{}]/gu, '\\$&')
    )
    .join('');
  return new RegExp(`^${source}$`, 'u');
}

/** Whether a filter takes a name: the last pattern that fits decides, `!` takes it out. */
function passes(globs, name) {
  let isIn = false;
  for (const glob of globs)
    if (patternOf(glob.replace(/^!/u, '')).test(name)) isIn = !glob.startsWith('!');
  return isIn;
}

/** Whether main and at least one of `files` pass the filters of a trigger. */
function canStart(name, block, files) {
  const filters = new Map();
  block.forEach((line, at) => {
    if (!line.trim() || indentOf(line) !== 4) return;
    filters.set(line.trim().replace(/:.*$/u, ''), listAt(block, at));
  });
  if (name === 'schedule' || name === 'merge_group') return true;
  for (const key of filters.keys())
    if (!/^(branches|paths|tags)(-ignore)?$|^types$/u.test(key))
      throw new Error(`unknown filter ${key} of ${name}`);
  const branches = filters.get('branches');
  // A push that names tags alone starts for no branch.
  if (!branches && !filters.has('branches-ignore') && filters.has('tags')) return false;
  if (branches && !passes(branches, 'main')) return false;
  if (passes(filters.get('branches-ignore') ?? [], 'main')) return false;
  const paths = filters.get('paths');
  if (paths && !files.some(file => passes(paths, file))) return false;
  const ignored = filters.get('paths-ignore') ?? [];
  return files.some(file => !passes(ignored, file));
}

/** Whether an event starts the workflow by itself, for main and a file of the repo. */
function startsItself(lines, files) {
  const at = lines.findIndex(line => /^["']?on["']?:/u.test(line));
  if (at === -1) throw new Error('no `on:`');
  const isInline = lines[at].replace(/^[^:]*:/u, '').trim() !== '';
  const block = isInline ? [] : blockAt(lines, at);
  const triggers = isInline
    ? listAt(lines, at).map(name => ({ name, filters: [] }))
    : block.flatMap((line, i) =>
        line.trim() && indentOf(line) === 2
          ? [{ name: line.trim().replace(/^- |:.*$/gu, ''), filters: blockAt(block, i) }]
          : []
      );
  for (const { name } of triggers)
    if (!knownTriggers.includes(name)) throw new Error(`unknown trigger ${name}`);
  return triggers.some(
    ({ name, filters }) => automaticTriggers.includes(name) && canStart(name, filters, files)
  );
}

/** The jobs of a workflow by name, each as its lines. */
function jobsOf(lines) {
  const at = lines.findIndex(line => /^jobs:/u.test(line));
  if (at === -1) return new Map();
  const block = blockAt(lines, at);
  return new Map(
    block.flatMap((line, i) =>
      line.trim() && indentOf(line) === 2
        ? [[line.trim().replace(/:.*$/u, ''), blockAt(block, i)]]
        : []
    )
  );
}

/** Whether a job, or one it needs, may be skipped or may fail unseen. */
function isConditional(jobs, name) {
  const job = jobs.get(name);
  if (!job) throw new Error(`no job ${name}`);
  if (job.some(line => /^ {4}(if|continue-on-error):/u.test(line))) return true;
  const needsAt = job.findIndex(line => /^ {4}needs:/u.test(line));
  return needsAt !== -1 && listAt(job, needsAt).some(needed => isConditional(jobs, needed));
}

const directoryIn = lines =>
  lines.map(line => /^\s*(?:- )?working-directory:\s*(\S+)/u.exec(line)?.[1]).find(Boolean);

/** The test commands an automatic workflow runs, each with its directory. */
function testCommandsOf(text, files = ['a.ts']) {
  const lines = text
    .split('\n')
    .map(line => (/^\s*#/u.test(line) ? '' : line.replace(/\s#.*$/u, '')));
  if (!startsItself(lines, files)) return [];
  const jobs = jobsOf(lines);
  const commands = [];
  for (const [name, job] of jobs) {
    const stepsAt = job.findIndex(line => /^\s*steps:/u.test(line));
    if (stepsAt === -1) continue;
    const steps = [stepsAt, stepsAt + 1 + blockAt(job, stepsAt).length];
    const jobHead = [...job.slice(0, steps[0]), ...job.slice(steps[1])];
    job.forEach((line, at) => {
      if (at <= steps[0] || at >= steps[1] || /^\s*(- )?(name|uses|id|key):/u.test(line)) return;
      if (!testCommand.test(line)) return;
      let command = line.replace(/^\s*(- )?run:\s*(?=[^|>\s])/u, '').trim();
      // A command may be continued, and the line that names the test may be a
      // continuation itself.
      for (let before = at - 1; job[before].trim().endsWith('\\'); before -= 1)
        command = `${job[before].trim().slice(0, -1).trim()} ${command}`;
      for (let next = at + 1; command.endsWith('\\'); next += 1)
        command = `${command.slice(0, -1).trim()} ${job[next].trim()}`;
      // The step is the list item around the line.
      let stepAt = at;
      while (!/^\s*- /u.test(job[stepAt])) stepAt = parentOf(job, stepAt);
      const step = [job[stepAt], ...blockAt(job, stepAt)];
      if (
        isConditional(jobs, name) ||
        step.some(entry => /^\s*(- )?(if|continue-on-error):/u.test(entry))
      )
        throw new Error(`conditional test command: ${command}`);
      commands.push({ command, cwd: directoryIn(step) ?? directoryIn(jobHead) ?? '.' });
    });
  }
  return commands;
}

/** What a workflow's test command runs, or an error for a form not known. */
function readCommand(command) {
  if (command === 'pnpm test:unit') return { runner: 'vitest' };
  // The same specs as `pnpm test:unit`, with coverage.
  if (command === 'pnpm test:coverage') return { runner: 'none' };
  const args = [...command.matchAll(/(?:[^\s"']|"[^"]*"|'[^']*')+/gu)].map(([word]) =>
    word.replace(/["']/gu, '')
  );
  if (args[0] === 'xvfb-run') {
    args.shift();
    while (args[0]?.startsWith('--')) args.shift();
  }
  const [pnpm, ...rest] = args;
  if (rest[0] === 'exec') rest.shift();
  if (
    pnpm !== 'pnpm' ||
    rest[0] !== 'playwright' ||
    rest[1] !== 'test' ||
    /[$`]/u.test(command) ||
    /[&|;<>]/u.test(command.replace(/"[^"]*"|'[^']*'/gu, ''))
  )
    throw new Error(`unknown test command: ${command}`);
  return { runner: 'playwright', args: rest.slice(2) };
}

/** `args` without the flags that pick tests by title. */
function withoutTitleFilter(args) {
  const kept = [];
  for (let i = 0; i < args.length; i += 1) {
    if (['--grep', '-g', '--grep-invert'].includes(args[i])) i += 1;
    else if (!/^--grep(-invert)?=/u.test(args[i])) kept.push(args[i]);
  }
  return kept;
}

/** The title filter a runner's config sets, or undefined: no list of tests shows one. */
function titleFilterIn(text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
  return /\b(grep|grepInvert|testNamePattern)\b/u.exec(code)?.[1];
}

/** Whether a vitest file without a test that runs is a plan: `todo` tests and no other. */
function isPlan(text) {
  const calls = [...text.matchAll(/\b(?:it|test)((?:\.\w+)*)\s*\(/gu)];
  return calls.length > 0 && calls.every(([, modifiers]) => modifiers === '.todo');
}

function readExceptions(text) {
  return text
    .split('\n')
    .filter(line => line.trim() && !line.startsWith('#'))
    .map(line => {
      const [file, title, reason, ...rest] = line.split('|');
      if (!file || !title || rest.length > 0 || !REASONS.includes(reason))
        throw new Error(
          `${listFile}: not "<path>|<full title or *>|<${REASONS.join(', ')}>": ${line}`
        );
      return { file, title, reason };
    });
}

/**
 * `specs`: every spec file. `run`: the files a workflow runs. `left`: per run
 * file, the titles its workflow leaves out. `base`: the exceptions of the base
 * commit, or null when it has none to compare with.
 */
function judge({ specs, run, left, exceptions, base }) {
  const errors = [];
  const whole = new Set(exceptions.filter(e => e.title === '*').map(e => e.file));
  const seen = new Set();
  const inBase = base && new Set(base.map(e => `${e.file}|${e.title}`));
  for (const { file, title } of exceptions) {
    const key = `${file}|${title}`;
    if (seen.has(key)) errors.push(`listed twice: ${key}`);
    seen.add(key);
    if (inBase && !inBase.has(key)) errors.push(`new entry, the list only shrinks: ${key}`);
    if (!specs.includes(file)) errors.push(`listed, but there is no such file: ${file}`);
    else if (title === '*' && run.has(file)) errors.push(`listed, but a workflow runs it: ${file}`);
    else if (title !== '*' && !(left.get(file) ?? []).includes(title))
      errors.push(`listed, but no workflow leaves such a title out: ${key}`);
  }
  for (const file of specs)
    if (!run.has(file) && !whole.has(file)) errors.push(`no workflow runs it: ${file}`);
  for (const [file, titles] of left)
    for (const name of titles)
      if (!exceptions.some(e => e.file === file && e.title === name))
        errors.push(`its workflow leaves this test out: ${file}: ${name}`);
  return errors;
}

const exec = promisify(execFile);
async function runnerJson(cwd, args, opening) {
  const { stdout } = await exec('pnpm', ['exec', ...args], { cwd, maxBuffer: 2 ** 28 });
  const at = stdout.search(opening);
  if (at === -1) throw new Error(`${args.join(' ')} in ${cwd}: no JSON`);
  return JSON.parse(stdout.slice(at));
}
const relative = file => path.relative(root, file).split(path.sep).join('/');

async function vitestFiles(workspace) {
  const cwd = path.join(root, workspace);
  const directory = mkdtempSync(path.join(tmpdir(), 'idle-specs-'));
  try {
    const listed = path.join(directory, 'tests.json');
    // It names the tests that would run, so a file with none of them is missing.
    // The json reporter ignores what a file logs while it is read; the default one fails on it.
    const args = ['exec', 'vitest', 'list', '--reporter=json', `--json=${listed}`];
    await exec('pnpm', args, { cwd, maxBuffer: 2 ** 28 });
    return JSON.parse(readFileSync(listed, 'utf8')).map(({ file }) => relative(file));
  } finally {
    rmSync(directory, { recursive: true });
  }
}

async function playwrightTests(cwd, args) {
  const report = await runnerJson(
    path.join(root, cwd),
    ['playwright', 'test', ...args, '--list', '--reporter=json'],
    /^\{/mu
  );
  if (report.errors.length > 0) throw new Error(`playwright --list: ${report.errors[0].message}`);
  const tests = new Map();
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      if (spec.tests.every(({ expectedStatus }) => expectedStatus === 'skipped')) continue;
      const file = relative(path.join(report.config.rootDir, spec.file));
      tests.set(file, [...(tests.get(file) ?? []), [...titles, spec.title].join(' > ')]);
    }
    for (const inner of suite.suites ?? []) walk(inner, [...titles, inner.title]);
  };
  for (const suite of report.suites) walk(suite, []);
  return tests;
}

function gitText(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 28 });
}

/** The exceptions at `commit`, null when it has no such script; throws when it cannot be read. */
function exceptionsAt(commit) {
  const found = gitText('ls-tree', '--name-only', commit, '--', listFile, scriptFile).split('\n');
  if (!found.includes(scriptFile)) return null;
  return readExceptions(gitText('show', `${commit}:${listFile}`));
}

async function main(baseCommit) {
  const files = gitText('ls-files', '-co', '--exclude-standard')
    .split('\n')
    .filter(file => file && existsSync(path.join(root, file)));
  const specs = files.filter(file => specFile.test(file));
  const run = new Set();
  const planned = new Map();
  const kept = new Map();

  for (const file of files) {
    if (!/(^|\/)(vitest|playwright)[^/]*\.[cm]?[jt]s$/u.test(file)) continue;
    const filter = titleFilterIn(readFileSync(path.join(root, file), 'utf8'));
    if (filter) throw new Error(`${file}: \`${filter}\` leaves tests out unseen`);
  }

  const workflows = '.github/workflows';
  const commands = readdirSync(path.join(root, workflows))
    .filter(name => /\.ya?ml$/u.test(name))
    .flatMap(name => {
      try {
        return testCommandsOf(readFileSync(path.join(root, workflows, name), 'utf8'), files).map(
          ({ command, cwd }) => ({ cwd, ...readCommand(command) })
        );
      } catch (error) {
        throw new Error(`${name}: ${error.message}`);
      }
    });

  const scriptsOf = file => JSON.parse(readFileSync(path.join(root, file), 'utf8')).scripts ?? {};
  if (commands.some(({ runner }) => runner === 'vitest')) {
    if (scriptsOf('package.json')['test:unit'] !== 'turbo run test:unit')
      throw new Error('package.json: test:unit is not `turbo run test:unit`');
    const workspaces = files.filter(file =>
      /^((apps|packages)\/[^/]+|tools)\/package\.json$/u.test(file)
    );
    const lists = await Promise.all(
      workspaces.map(async file => {
        const script = scriptsOf(file)['test:unit'];
        if (script === undefined) return [];
        if (script !== 'vitest run') throw new Error(`${file}: test:unit is not \`vitest run\``);
        return vitestFiles(path.dirname(file));
      })
    );
    for (const file of lists.flat()) run.add(file);
    for (const file of specs)
      if (!run.has(file) && isPlan(readFileSync(path.join(root, file), 'utf8'))) run.add(file);
  }

  for (const { runner, cwd, args } of commands) {
    if (runner !== 'playwright') continue;
    for (const [file, titles] of await playwrightTests(cwd, args)) {
      run.add(file);
      kept.set(file, [...(kept.get(file) ?? []), ...titles]);
    }
    for (const [file, titles] of await playwrightTests(cwd, withoutTitleFilter(args)))
      planned.set(file, titles);
  }
  const left = new Map();
  for (const [file, titles] of planned) {
    const missing = titles.filter(title => !(kept.get(file) ?? []).includes(title));
    if (missing.length > 0 && run.has(file)) left.set(file, missing);
  }

  const exceptions = readExceptions(readFileSync(path.join(root, listFile), 'utf8'));
  const errors = judge({ specs, run, left, exceptions, base: exceptionsAt(baseCommit) });
  for (const error of errors) console.error(error);
  console.log(
    `${specs.length} spec files, ${specs.filter(file => run.has(file)).length} run by a workflow, ${exceptions.length} exceptions, ${errors.length} errors`
  );
  return errors.length === 0;
}

function selfTest() {
  const failures = [];
  let count = 0;
  const check = (name, actual, expected) => {
    count += 1;
    if (JSON.stringify(actual) !== JSON.stringify(expected))
      failures.push(`${name}: ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  };
  const message = run => {
    try {
      run();
      return 'no error';
    } catch (error) {
      return error.message;
    }
  };

  const state = {
    specs: ['a.spec.ts', 'b.spec.ts'],
    run: new Set(['a.spec.ts']),
    left: new Map(),
    exceptions: [{ file: 'b.spec.ts', title: '*', reason: 'ui' }],
    base: [{ file: 'b.spec.ts', title: '*', reason: 'ui' }],
  };
  check('clean', judge(state), []);
  check('idle file', judge({ ...state, exceptions: [] }), ['no workflow runs it: b.spec.ts']);
  check('listed and run', judge({ ...state, run: new Set(state.specs) }), [
    'listed, but a workflow runs it: b.spec.ts',
  ]);
  check('listed and gone', judge({ ...state, specs: ['a.spec.ts'] }), [
    'listed, but there is no such file: b.spec.ts',
  ]);
  check('new entry', judge({ ...state, base: [] }), [
    'new entry, the list only shrinks: b.spec.ts|*',
  ]);
  check(
    'an entry less than the base',
    judge({ ...state, run: new Set(state.specs), exceptions: [] }),
    []
  );
  check('no list to compare with', judge({ ...state, base: null }), []);
  check(
    'listed twice',
    judge({ ...state, exceptions: [...state.exceptions, ...state.exceptions] }),
    ['listed twice: b.spec.ts|*']
  );
  const title = { file: 'a.spec.ts', title: 'old > x', reason: 'ui' };
  const partly = { ...state, left: new Map([['a.spec.ts', ['old > x']]]) };
  check('title left out', judge(partly), ['its workflow leaves this test out: a.spec.ts: old > x']);
  const listed = { ...partly, exceptions: [...state.exceptions, title], base: null };
  check('title listed', judge(listed), []);
  check(
    'part of a title',
    judge({ ...listed, exceptions: [...state.exceptions, { ...title, title: 'old' }] }),
    [
      'listed, but no workflow leaves such a title out: a.spec.ts|old',
      'its workflow leaves this test out: a.spec.ts: old > x',
    ]
  );
  check('title listed and run', judge({ ...listed, left: new Map() }), [
    'listed, but no workflow leaves such a title out: a.spec.ts|old > x',
  ]);

  check('exception', readExceptions('# c\n\na.spec.ts|*|ui\n'), [
    { file: 'a.spec.ts', title: '*', reason: 'ui' },
  ]);
  for (const line of ['a|*|other', 'a|ui', 'a|*|ui|more'])
    check(line, message(() => readExceptions(line)).endsWith(line), true);

  const workflow = (on, step, head = '') =>
    `on:\n${on}\njobs:\n  t:\n    name: t\n${head}    steps:\n      - name: pnpm test:unit\n        ${step}\n      - run: pnpm lint\n`;
  const unit = 'run: pnpm test:unit';
  check('push', testCommandsOf(workflow('  push:\n    branches: [main]', unit)), [
    { command: 'pnpm test:unit', cwd: '.' },
  ]);
  check('manual', testCommandsOf(workflow('  workflow_dispatch:', unit)), []);
  check('manual inline', testCommandsOf(`on: workflow_dispatch\njobs:\n`), []);
  check(
    'unknown trigger',
    message(() => testCommandsOf(workflow('  release:', unit))),
    'unknown trigger release'
  );
  check('comment', testCommandsOf(workflow('  push:', `# ${unit}`)), []);
  check(
    'continued line and job directory',
    testCommandsOf(
      workflow(
        '  push:',
        'run: |\n          xvfb-run \\\n            pnpm exec playwright test \\\n            tests/a',
        '    defaults:\n      run:\n        working-directory: apps/x\n'
      )
    ),
    [{ command: 'xvfb-run pnpm exec playwright test tests/a', cwd: 'apps/x' }]
  );
  check(
    'conditional step',
    message(() => testCommandsOf(workflow('  push:', `if: false\n        ${unit}`))),
    'conditional test command: pnpm test:unit'
  );
  check(
    'conditional job',
    message(() => testCommandsOf(workflow('  push:', unit, '    if: false\n'))),
    'conditional test command: pnpm test:unit'
  );
  check(
    'condition after the steps',
    message(() => testCommandsOf(`${workflow('  push:', unit)}    if: false\n`)),
    'conditional test command: pnpm test:unit'
  );
  for (const needs of ['needs: a', 'needs: [b, a]', 'needs:\n      - a'])
    check(
      needs,
      message(() =>
        testCommandsOf(
          `${workflow('  push:', unit, `    ${needs}\n`)}  a:\n    needs: b\n  b:\n    if: false\n`
        )
      ),
      'conditional test command: pnpm test:unit'
    );
  check(
    'needs a job that runs',
    testCommandsOf(`${workflow('  push:', unit, '    needs: a\n')}  a:\n    name: a\n`).length,
    1
  );
  for (const [filter, runs] of [
    ["branches: ['**']", 1],
    ['branches: [dev]', 0],
    ["branches:\n      - '**'\n      - '!main'", 0],
    ['branches-ignore: [main]', 0],
    ["tags: ['v*']", 0],
    ["paths: ['src/**']", 1],
    ["paths:\n      - '**/b.ts'", 1],
    ["paths: ['lib/**']", 0],
    ["paths: ['src/**', '!src/**']", 0],
    ["paths-ignore: ['**']", 0],
  ])
    check(
      filter,
      testCommandsOf(workflow(`  push:\n    ${filter}`, unit), ['src/a/b.ts']).length,
      runs
    );
  check(
    'unknown filter pattern',
    message(() => testCommandsOf(workflow("  push:\n    paths: ['a?']", unit))),
    'unknown filter pattern a?'
  );

  check(
    'config without a title filter',
    titleFilterIn('/* grep */\n// grep\ntestDir: 1'),
    undefined
  );
  for (const key of ['grepInvert', 'grep', 'testNamePattern'])
    check(key, titleFilterIn(`{\n  ${key}: /x/,\n}`), key);

  check('plan', isPlan("describe('a', () => {\n  it.todo('b');\n  test.todo(\n'c');\n});"), true);
  check('skipped file', isPlan("describe.skip('a', () => {\n  it('b', () => {});\n});"), false);
  check('skipped test in a plan', isPlan("it.todo('a');\nit.skip('b', () => {});"), false);

  check('unit command', readCommand('pnpm test:unit'), { runner: 'vitest' });
  check(
    'playwright command',
    readCommand(
      `xvfb-run --auto-servernum --server-args='-screen 0 1x1' pnpm playwright test tests/a --workers=1 --grep-invert "b c|d"`
    ),
    { runner: 'playwright', args: ['tests/a', '--workers=1', '--grep-invert', 'b c|d'] }
  );
  for (const command of [
    'pnpm vitest run',
    'pnpm playwright test $FILES',
    'pnpm playwright test a || true',
    'pnpm test',
  ])
    check(
      command,
      message(() => readCommand(command)),
      `unknown test command: ${command}`
    );
  check(
    'title filter',
    withoutTitleFilter(['a', '-g', 'x', '--grep=y', '--grep-invert', 'z', '--workers=1']),
    ['a', '--workers=1']
  );

  for (const failure of failures) console.error(failure);
  console.log(`self-test: ${count - failures.length} of ${count} cases hold`);
  return failures.length === 0;
}

const [option, value, ...more] = process.argv.slice(2);
const isBase = option === '--base' && value !== undefined && more.length === 0;
if (option !== undefined && option !== '--self-test' && !isBase)
  throw new Error('Usage: check-idle-specs.mjs [--base <commit> | --self-test]');
const ok = option === '--self-test' ? selfTest() : await main(isBase ? value : 'origin/main');
process.exit(ok ? 0 : 1);
