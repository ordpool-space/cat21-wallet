#!/usr/bin/env node
/**
 * Fails when a spec file is run by no workflow, outside a fixed list.
 *
 * A spec nobody runs protects nothing: it turns red without anyone noticing.
 * The script takes every `*.spec.*` and `*.test.*` file of the repo and asks
 * the test runners themselves which of them the workflows run:
 *   - only a workflow that starts by a push to main or on a schedule counts, and
 *     for a push only for the spec files its path filter takes: a change of the
 *     spec has to start it. One for pull requests alone does not count, since
 *     changes reach main without one;
 *   - `pnpm test:unit` runs `vitest run` in every workspace that has a
 *     `test:unit` script, so `vitest list` answers per workspace;
 *   - `playwright test <args>` is asked again with the same arguments and
 *     `--list`, once per shard: `--shard=${{ matrix.shard }}/2` runs what the
 *     shards named in the job's matrix run together;
 *   - a file whose tests are all skipped is not run. One that holds nothing but
 *     `todo` tests is a plan and needs no entry;
 *   - a file with test calls is a spec file whatever its name.
 * Every `skip`, `fixme`, `skipIf`, `runIf` and `only` in a file that is run
 * needs an entry with their number.
 * A test command in a form the script does not know, one behind an `if:` of its
 * step, its job or a job it needs, and a title filter in a runner's config fail
 * it: what cannot be read is not known to run.
 *
 * Exceptions: scripts/idle-specs-exceptions.txt, one per line,
 *   <path>|<full title "describe > test", or * for the whole file>|<reason>
 *   <path>|skips <number>|<reason>
 * An entry fails the script when its file is gone, when its file or title is
 * run, and when the number of skips is another one. The list only shrinks:
 * scripts/idle-specs-ceiling.txt holds the number of its exceptions, an entry of
 * skips counted with its number. One less lowers it in the same change, and one
 * more shows in a diff as that one line going up.
 *
 * Not seen: a workflow switched off on GitHub itself, which no file of the repo
 * says, and a test that ends early by its own `if` or `return`.
 *
 * Needs built packages (the vitest configs import one).
 * Usage: node scripts/check-idle-specs.mjs [--self-test]
 */
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';

const REASONS = [
  'stacks',
  'red, needs repair',
  'feature removed',
  'plan',
  'not a test',
  'goes with apps/web',
  'one case of a table',
];

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const listFile = 'scripts/idle-specs-exceptions.txt';
/** Holds how many exceptions the list has. The number only goes down. */
const ceilingFile = 'scripts/idle-specs-ceiling.txt';
const specFile = /\.(spec|test)\.[cm]?[jt]sx?$/u;
const automaticTriggers = ['push', 'schedule'];
const knownTriggers = [
  ...automaticTriggers,
  'pull_request',
  'merge_group',
  'workflow_dispatch',
  'workflow_call',
];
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
  if (name === 'schedule') return true;
  for (const key of filters.keys())
    if (!/^(branches|paths|tags)(-ignore)?$/u.test(key))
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

/** The shards a job's matrix names; any other key of a matrix could leave some out. */
function shardsOf(job) {
  const at = job.findIndex(line => /^ {6}matrix:/u.test(line));
  const matrix = at === -1 ? [] : blockAt(job, at);
  const keys = matrix.filter(line => line.trim() && indentOf(line) === 8);
  if (keys.length !== 1 || !/^ {8}shard:/u.test(keys[0]))
    throw new Error('a shard without a matrix that names `shard` alone');
  return listAt(matrix, matrix.indexOf(keys[0]));
}

/**
 * The test commands an automatic workflow runs, each with its directory and
 * whether a change of a file starts it. A sharded command is one per shard.
 */
function testCommandsOf(text, files = ['a.ts']) {
  const lines = text
    .split('\n')
    .map(line => (/^\s*#/u.test(line) ? '' : line.replace(/\s#.*$/u, '')));
  if (!startsItself(lines, files)) return [];
  const startsFor = file => startsItself(lines, [file]);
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
      const cwd = directoryIn(step) ?? directoryIn(jobHead) ?? '.';
      const shard = '${{ matrix.shard }}';
      for (const number of command.includes(shard) ? shardsOf(jobHead) : [''])
        commands.push({ command: command.replaceAll(shard, number), cwd, startsFor });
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

/** `args` without the flags that pick tests by title or shard. */
function withoutFilters(args) {
  const kept = [];
  for (let i = 0; i < args.length; i += 1) {
    if (['--grep', '-g', '--grep-invert'].includes(args[i])) i += 1;
    else if (!/^--(grep(-invert)?|shard)=/u.test(args[i])) kept.push(args[i]);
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

function parse(text, name) {
  const kind = /x$/u.test(name) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, false, kind);
}

function countNodes(node, isCounted) {
  let count = isCounted(node) ? 1 : 0;
  ts.forEachChild(node, child => {
    count += countNodes(child, isCounted);
  });
  return count;
}

/** `it` of `it.each(rows)`: the name a chain of calls and properties begins with. */
function rootOf(node) {
  let root = node;
  while (ts.isPropertyAccessExpression(root) || ts.isCallExpression(root)) root = root.expression;
  return ts.isIdentifier(root) ? root.text : '';
}

const testNames = ['it', 'test', 'describe'];

/**
 * The names a file calls its test functions by: the usual ones, one an import
 * renames, one a variable takes over, and `v.it` of a runner imported whole.
 */
function namesOfTests(source) {
  const names = new Set(testNames);
  const runners = new Set();
  const read = node => {
    if (ts.isImportSpecifier(node) && testNames.includes(node.propertyName?.text))
      names.add(node.name.text);
    if (
      ts.isImportDeclaration(node) &&
      ['vitest', '@playwright/test'].includes(node.moduleSpecifier.text) &&
      node.importClause?.namedBindings &&
      ts.isNamespaceImport(node.importClause.namedBindings)
    )
      runners.add(node.importClause.namedBindings.name.text);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      names.has(rootOf(node.initializer))
    )
      names.add(node.name.text);
    ts.forEachChild(node, read);
  };
  read(source);
  return { names, runners };
}

/** Whether a call or property chain begins with a test function. */
function beginsWithTest(node, { names, runners }) {
  const root = rootOf(node);
  if (!runners.has(root)) return names.has(root);
  let member = node;
  while (!ts.isPropertyAccessExpression(member) || !ts.isIdentifier(member.expression))
    member = member.expression;
  return testNames.includes(member.name.text);
}

/** How often a spec file names one of the ways to leave a test out. */
function skipsIn(text, name = 'a.tsx') {
  const ways = ['skip', 'fixme', 'skipIf', 'runIf'];
  const source = parse(text, name);
  const names = namesOfTests(source);
  return countNodes(source, node => {
    if (ts.isPropertyAccessExpression(node))
      return (
        ways.includes(node.name.text) ||
        (node.name.text === 'only' && beginsWithTest(node.expression, names))
      );
    if (ts.isElementAccessExpression(node))
      return ts.isStringLiteralLike(node.argumentExpression)
        ? [...ways, 'only'].includes(node.argumentExpression.text)
        : false;
    if (ts.isPropertyAssignment(node) || ts.isBindingElement(node))
      return [...ways, 'only'].includes((node.propertyName ?? node.name).text);
    return false;
  });
}

/** Whether a file calls `describe`, `it` or `test` with a title and a function. */
function holdsTests(text, name = 'a.tsx') {
  if (!/\b(?:describe|it|test)\b[^;]*\(|\b(?:describe|it|test) as\b/u.test(text)) return false;
  const source = parse(text, name);
  const names = namesOfTests(source);
  return (
    countNodes(
      source,
      node =>
        ts.isCallExpression(node) &&
        beginsWithTest(node.expression, names) &&
        node.arguments.slice(1).some(a => ts.isArrowFunction(a) || ts.isFunctionExpression(a))
    ) > 0
  );
}

function readExceptions(text) {
  return text
    .split('\n')
    .filter(line => line.trim() && !line.startsWith('#'))
    .map(line => {
      const [file, title, reason, ...rest] = line.split('|');
      if (!file || !title || rest.length > 0 || !REASONS.includes(reason))
        throw new Error(
          `${listFile}: not "<path>|<full title, * or skips n>|<${REASONS.join(' or ')}>": ${line}`
        );
      const skips = /^skips ([1-9]\d*)$/u.exec(title)?.[1];
      return skips
        ? { file, title: 'skips', reason, skips: Number(skips) }
        : { file, title, reason };
    });
}

/**
 * `specs`: every spec file. `run`: the files a workflow runs. `left`: per run
 * file, the titles its workflow leaves out. `skips`: per run file, how often it
 * leaves a test out itself. `ceiling`: how many exceptions there have to be.
 */
function judge({ specs, run, left, skips, exceptions, ceiling }) {
  const errors = [];
  const count = exceptions.reduce((sum, e) => sum + (e.skips ?? 1), 0);
  if (count > ceiling)
    errors.push(`${count} exceptions, and ${ceilingFile} allows ${ceiling}: the list only shrinks`);
  if (count < ceiling)
    errors.push(`${count} exceptions: lower the number in ${ceilingFile} from ${ceiling}`);
  const whole = new Set(exceptions.filter(e => e.title === '*').map(e => e.file));
  const seen = new Set();
  for (const { file, title } of exceptions) {
    const key = `${file}|${title}`;
    if (seen.has(key)) errors.push(`listed twice: ${key}`);
    seen.add(key);
    if (!specs.includes(file)) errors.push(`listed, but there is no such file: ${file}`);
    else if (title === 'skips') {
      if (!skips.has(file)) errors.push(`listed, but no test in it is skipped: ${file}`);
    } else if (title === '*' && run.has(file))
      errors.push(`listed, but a workflow runs it: ${file}`);
    else if (title !== '*' && !(left.get(file) ?? []).includes(title))
      errors.push(`listed, but no workflow leaves such a title out: ${key}`);
  }
  for (const file of specs)
    if (!run.has(file) && !whole.has(file)) errors.push(`no workflow runs it: ${file}`);
  for (const [file, found] of skips) {
    const listed = exceptions.find(e => e.file === file && e.title === 'skips')?.skips ?? 0;
    if (found !== listed) errors.push(`skips ${found}, the list says ${listed}: ${file}`);
  }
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

function readCeiling(text) {
  if (!/^\d+\n?$/u.test(text)) throw new Error(`${ceilingFile}: not a number alone`);
  return Number(text);
}

async function main() {
  const files = gitText('ls-files', '-co', '--exclude-standard')
    .split('\n')
    .filter(file => file && existsSync(path.join(root, file)));
  const textOf = file => readFileSync(path.join(root, file), 'utf8');
  const specs = files.filter(
    file => specFile.test(file) || (/\.[cm]?[jt]sx?$/u.test(file) && holdsTests(textOf(file), file))
  );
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
          ({ command, cwd, startsFor }) => ({ cwd, startsFor, ...readCommand(command) })
        );
      } catch (error) {
        throw new Error(`${name}: ${error.message}`);
      }
    });

  const scriptsOf = file => JSON.parse(readFileSync(path.join(root, file), 'utf8')).scripts ?? {};
  const units = commands.filter(({ runner }) => runner === 'vitest');
  if (units.length > 0) {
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
    for (const file of lists.flat())
      if (units.some(({ startsFor }) => startsFor(file))) run.add(file);
    for (const file of specs)
      if (!run.has(file) && isPlan(readFileSync(path.join(root, file), 'utf8'))) run.add(file);
  }

  for (const { runner, cwd, args, startsFor } of commands) {
    if (runner !== 'playwright') continue;
    for (const [file, titles] of await playwrightTests(cwd, args)) {
      if (!startsFor(file)) continue;
      run.add(file);
      kept.set(file, [...(kept.get(file) ?? []), ...titles]);
    }
    for (const [file, titles] of await playwrightTests(cwd, withoutFilters(args)))
      planned.set(file, titles);
  }
  const left = new Map();
  for (const [file, titles] of planned) {
    const missing = titles.filter(title => !(kept.get(file) ?? []).includes(title));
    if (missing.length > 0 && run.has(file)) left.set(file, missing);
  }

  const skips = new Map(
    specs
      .filter(file => run.has(file))
      .map(file => [file, skipsIn(textOf(file), file)])
      .filter(([, count]) => count > 0)
  );

  const exceptions = readExceptions(textOf(listFile));
  const errors = judge({
    specs,
    run,
    left,
    skips,
    exceptions,
    ceiling: readCeiling(textOf(ceilingFile)),
  });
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
    skips: new Map(),
    ceiling: 1,
    exceptions: [{ file: 'b.spec.ts', title: '*', reason: 'stacks' }],
  };
  check('clean', judge(state), []);
  check('idle file', judge({ ...state, exceptions: [], ceiling: 0 }), [
    'no workflow runs it: b.spec.ts',
  ]);
  check('listed and run', judge({ ...state, run: new Set(state.specs) }), [
    'listed, but a workflow runs it: b.spec.ts',
  ]);
  check('listed and gone', judge({ ...state, specs: ['a.spec.ts'] }), [
    'listed, but there is no such file: b.spec.ts',
  ]);
  check(
    'listed twice',
    judge({ ...state, ceiling: 2, exceptions: [...state.exceptions, ...state.exceptions] }),
    ['listed twice: b.spec.ts|*']
  );
  const title = { file: 'a.spec.ts', title: 'old > x', reason: 'stacks' };
  const partly = { ...state, left: new Map([['a.spec.ts', ['old > x']]]) };
  check('title left out', judge(partly), ['its workflow leaves this test out: a.spec.ts: old > x']);
  const listed = {
    ...partly,
    exceptions: [...state.exceptions, title],
    ceiling: 2,
  };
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

  check('more exceptions than the ceiling', judge({ ...state, ceiling: 0 }), [
    '1 exceptions, and scripts/idle-specs-ceiling.txt allows 0: the list only shrinks',
  ]);
  check('fewer exceptions than the ceiling', judge({ ...state, ceiling: 2 }), [
    '1 exceptions: lower the number in scripts/idle-specs-ceiling.txt from 2',
  ]);
  const skipped = { ...state, skips: new Map([['a.spec.ts', 2]]) };
  const skips = count => ({
    ceiling: 3,
    exceptions: [...state.exceptions, { file: 'a.spec.ts', title: 'skips', skips: count }],
  });
  check('skips not listed', judge(skipped), ['skips 2, the list says 0: a.spec.ts']);
  check('skips listed', judge({ ...skipped, ...skips(2) }), []);
  check('one skip more, listed too', judge({ ...skipped, ...skips(3) }), [
    '4 exceptions, and scripts/idle-specs-ceiling.txt allows 3: the list only shrinks',
    'skips 2, the list says 3: a.spec.ts',
  ]);
  check('listed skips are gone', judge({ ...state, ...skips(2) }), [
    'listed, but no test in it is skipped: a.spec.ts',
  ]);
  check('ceiling', readCeiling('31\n'), 31);
  check(
    'ceiling with a comment',
    message(() => readCeiling('31 # more')),
    'scripts/idle-specs-ceiling.txt: not a number alone'
  );

  check('skips entry', readExceptions('a.spec.ts|skips 2|stacks'), [
    { file: 'a.spec.ts', title: 'skips', reason: 'stacks', skips: 2 },
  ]);
  check('exception', readExceptions('# c\n\na.spec.ts|*|stacks\n'), [
    { file: 'a.spec.ts', title: '*', reason: 'stacks' },
  ]);
  for (const line of ['a|*|other', 'a|stacks', 'a|*|stacks|more', 'a|skips 0|x'])
    check(line, message(() => readExceptions(line)).endsWith(line), true);

  const workflow = (on, step, head = '') =>
    `on:\n${on}\njobs:\n  t:\n    name: t\n${head}    steps:\n      - name: pnpm test:unit\n        ${step}\n      - run: pnpm lint\n`;
  const unit = 'run: pnpm test:unit';
  check('push', testCommandsOf(workflow('  push:\n    branches: [main]', unit)), [
    { command: 'pnpm test:unit', cwd: '.' },
  ]);
  check('manual', testCommandsOf(workflow('  workflow_dispatch:', unit)), []);
  check('pull request alone', testCommandsOf(workflow('  pull_request:', unit)), []);
  check(
    'pull request with a label',
    testCommandsOf(workflow('  pull_request:\n    types: [labeled]', unit)),
    []
  );
  check('merge queue alone', testCommandsOf(workflow('  merge_group:', unit)), []);
  check('schedule', testCommandsOf(workflow('  schedule:', unit)).length, 1);
  const [onSource] = testCommandsOf(workflow("  push:\n    paths: ['src/**']", unit), ['src/a.ts']);
  check(
    'a change of the spec starts it',
    ['src/a.spec.ts', 'tests/a.spec.ts'].map(onSource.startsFor),
    [true, false]
  );
  const sharded = (matrix, shards = '1, 2') =>
    testCommandsOf(
      workflow(
        '  push:',
        'run: pnpm playwright test --shard=${{ matrix.shard }}/2',
        `    strategy:\n      matrix:\n        ${matrix}: [${shards}]\n`
      )
    ).map(({ command }) => command);
  check('two shards', sharded('shard'), [
    'pnpm playwright test --shard=1/2',
    'pnpm playwright test --shard=2/2',
  ]);
  check('one shard of two', sharded('shard', '1'), ['pnpm playwright test --shard=1/2']);
  for (const matrix of ['part', "exclude: ['a']\n        shard"])
    check(
      `matrix ${matrix}`,
      message(() => sharded(matrix)),
      'a shard without a matrix that names `shard` alone'
    );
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

  for (const [code, count] of [
    ["it('a', () => {}); it.each([1])('b', () => {});", 0],
    ["describe.skip('a', () => {}); it.skip('b', () => {}); it('c', () => {});", 2],
    ["test('a', () => { test.skip(); test.skip(true, 'why'); });", 2],
    ["test.describe.fixme('a', () => {}); it.skipIf(x)('b', () => {}); it.runIf(x)('c', f);", 3],
    ["it('a', { skip: true }, () => {}); it('b', ({ skip }) => skip()); it['skip']('c', f);", 3],
    ["it.only('a', () => {}); describe.only('b', () => {}); list.only(1);", 2],
    ["import { it as t } from 'vitest';\nt.only('a', () => {});", 1],
    ["route('**/api/tx/*'); it.skip('a', f); route('**/x'); // it.skip('b')", 1],
  ])
    check(code, skipsIn(code), count);
  for (const [code, holds] of [
    ["test('a', async () => {});", true],
    ["test.describe('a', () => {});", true],
    ['it.each([1])(name, function () {});', true],
    ["/a/.test('b'); // it('a', () => {});", false],
    ["import { it as t } from 'vitest';\nt('a', () => {});", true],
    ["import { test as t } from '../fixtures';\nt.describe('a', () => {});", true],
    ["import { it } from 'vitest';\nconst t = it.extend({});\nt('a', () => {});", true],
    ["import * as v from 'vitest';\nv.it.each([1])('a', () => {});", true],
    ["import * as v from 'vitest';\nv.vi.mock('a', () => ({ it: 1 }));", false],
    ["import { it as t } from 'vitest';\nother('a', () => {});", false],
    ["import { test } from '../fixtures';\nexport const x = test.extend({ a: f });", false],
  ])
    check(code, holdsTests(code), holds);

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
    withoutFilters([
      'a',
      '-g',
      'x',
      '--grep=y',
      '--grep-invert',
      'z',
      '--shard=1/2',
      '--workers=1',
    ]),
    ['a', '--workers=1']
  );

  for (const failure of failures) console.error(failure);
  console.log(`self-test: ${count - failures.length} of ${count} cases hold`);
  return failures.length === 0;
}

const [option, ...more] = process.argv.slice(2);
if ((option !== undefined && option !== '--self-test') || more.length > 0)
  throw new Error('Usage: check-idle-specs.mjs [--self-test]');
const ok = option === '--self-test' ? selfTest() : await main();
process.exit(ok ? 0 : 1);
