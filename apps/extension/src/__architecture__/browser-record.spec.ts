import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  type BrowserEvent,
  browserEvent,
  memoryEvent,
  reportLines,
} from '../../scripts/browser-record.js';

const extension = path.resolve(__dirname, '../..');
const script = path.join(extension, 'scripts/browser-record.js');
const workflow = path.resolve(extension, '../../.github/workflows/extension:cat21-chain-e2e.yml');
const at = '2026-12-30T15:43:06.863Z';

const lastLine = 'browser-record: the tests have ended';

/** Lines of run 52782692673 (Playwright 1.65, Chromium 1254), the first one cut. */
const started = '  pw:browser <launched> pid=4711 +8ms';
const closing = '  pw:browser [pid=4711] <gracefully close start> +2s';
const ended = '  pw:browser [pid=4711] <process did exit: exitCode=0, signal=null> +50ms';
const dbus =
  '  pw:browser [pid=4711][err] [96704:96720:1230/154310.123456:ERROR:dbus/bus.cc:405] Failed to connect to the bus: Could not parse server address +0ms';
function event(line: string) {
  return browserEvent(line, at);
}

/** Public: the BIP39 reference vector, its first address, a transaction id, amounts. */
const secrets = [
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
  'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu',
  'bcrt1qcr8te4kr609gcawutmrza0j4xv80jy8zeqchgx',
  '98316dcb21daaa221865208fe0323616ee6dd84e6020b78bc6908e914ac03892',
  '46800 sats',
  '0.05000000 BTC',
];

describe('the record of the browser in the chain lane', () => {
  it('keeps when a browser started and how it ended', () => {
    expect(event('  pw:browser <launching> /chrome --no-first-run')).toEqual({
      at,
      kind: 'starting',
    });
    expect(event(started)).toEqual({ at, kind: 'started' });
    expect(event(closing)).toEqual({ at, kind: 'closing' });
    expect(event(ended)).toEqual({ at, kind: 'ended', code: '0', signal: 'null' });
    expect(
      event(ended.replace('exitCode=0, signal=null', 'exitCode=null, signal=SIGSEGV'))
    ).toEqual({ at, kind: 'ended', code: 'null', signal: 'SIGSEGV' });
    expect(event('  pw:browser [pid=4711] <will force kill> +30s')).toEqual({ at, kind: 'killed' });
  });

  it('keeps where in Chromium a message comes from, and a fault by its name', () => {
    expect(event(dbus)).toEqual({
      at,
      kind: 'message',
      severity: 'ERROR',
      source: 'dbus/bus.cc:405',
    });
    expect(event('  pw:browser [pid=1][err] Received signal 11 SEGV_MAPERR 000000000010')).toEqual({
      at,
      kind: 'fault',
      what: 'signal 11 (segmentation fault)',
    });
    expect(
      event(
        '  pw:browser [pid=1][err] FATAL ERROR: Reached heap limit - JavaScript heap out of memory'
      )
    ).toEqual({ at, kind: 'fault', what: 'JavaScript heap out of memory' });
    // The text of a page can say anything.
    expect(
      event('  pw:browser [pid=1][err] [1:1:1230/154310.1:INFO:CONSOLE:12] "server: out of memory"')
    ).toEqual({ at, kind: 'message', severity: 'INFO', source: 'of another place' });
    expect(event('  pw:browser [pid=1][err] [1:1:1230/154310.1:FATAL:pdf/engine.cc:7] x')).toEqual({
      at,
      kind: 'message',
      severity: 'FATAL',
      source: 'of another place',
    });
    expect(
      event('  pw:browser [pid=1][err] [1:1:1230/154310.1:ERROR:before ui/gl/a.cc:7] x')
    ).toEqual({ at, kind: 'message', severity: 'ERROR', source: 'of another place' });
    expect(event('error code: -35')).toBeNull();
  });

  it('holds no address, transaction id, amount or secret word, wherever a line has it', () => {
    const lines = secrets.flatMap(secret => [
      `  pw:browser ${secret}`,
      `  pw:browser [pid=1][err] ${secret}`,
      `  pw:browser [pid=1][out] ${secret}`,
      `  pw:browser <launching> /chrome --user-data-dir=/tmp/${secret}`,
      `  pw:browser <launched> pid=${secret}`,
      `  pw:browser [pid=${secret}] <process did exit: exitCode=0, signal=null>`,
      `  pw:browser [pid=1] <process did exit: exitCode=${secret}, signal=${secret}>`,
      `${dbus} ${secret}`,
      `  pw:browser [pid=1][err] [1:1:1230/154310.1:INFO:CONSOLE:12] "${secret}", source: ${secret}`,
      `  pw:browser [pid=1][err] [1:1:1230/154310.1:ERROR:${secret}.cc:405] text`,
      `  pw:browser [pid=1][err] [1:1:1230/154310.1:ERROR:${secret.replaceAll(' ', '/')}.cc:4] text`,
      `  pw:browser [pid=1][err] [1:1:1230/154310.1:ERROR:dbus/${secret}.cc:405] text`,
      `  pw:browser [pid=1][err] [1:1:1230/154310.1:INFO:CONSOLE:12] "[err] [1:ERROR:dbus/${secret.replaceAll(' ', '/')}.cc:46800]"`,
      `  pw:browser [pid=1][err] Received signal 11 ${secret}`,
    ]);
    const events = lines.map(event).filter(found => found !== null);
    expect(events).toHaveLength(lines.length);
    const kernelLog = secrets
      .map(
        secret =>
          `Out of memory: Killed process 1 (${secret}) ${secret}\nchrome[7]: segfault at ${secret}\n${secret}[7]: segfault`
      )
      .join('\n');
    const text = [JSON.stringify(events), ...reportLines(events, kernelLog)].join('\n');
    expect(text).toContain('segfault in chrome');
    const parts = secrets.flatMap(secret => secret.split(' ')).filter(part => part.length > 4);
    for (const part of parts) expect(text).not.toContain(part);
  });

  it('tells the least memory, the ends, the messages, and what happened in order', () => {
    function memory(minute: number, availableMb: number, swapUsedMb: number): BrowserEvent {
      return { at: `15:0${minute}`, kind: 'memory', availableMb, swapUsedMb };
    }
    const lines = reportLines(
      [
        memory(1, 14_000, 0),
        { at: '15:01', kind: 'started' },
        memory(2, 300, 12),
        { at: '15:02', kind: 'message', severity: 'ERROR', source: 'dbus/bus.cc:405' },
        { at: '15:03', kind: 'message', severity: 'ERROR', source: 'dbus/bus.cc:405' },
        memory(3, 9000, 4),
        { at: '15:03', kind: 'message', severity: 'FATAL', source: 'base/check.cc:7' },
        { at: '15:03', kind: 'ended', code: 'null', signal: 'SIGSEGV' },
      ],
      'a kernel line'
    );
    expect(lines).toEqual([
      'memory: from 15:01 to 15:03, least available 300 MB at 15:02, most swap used 12 MB',
      'kernel: ended no process',
      'browser: 1 x started, first 15:01, last 15:01',
      'browser: 2 x ERROR dbus/bus.cc:405, first 15:02, last 15:03',
      'browser: 1 x FATAL base/check.cc:7, first 15:03, last 15:03',
      'browser: 1 x ended, code null, signal SIGSEGV, first 15:03, last 15:03',
      'in order:',
      '15:01 started',
      '15:03 FATAL base/check.cc:7',
      '15:03 ended, code null, signal SIGSEGV',
    ]);
    expect(
      memoryEvent(
        'MemTotal: 9 kB\nMemAvailable:  2048 kB\nSwapTotal: 4096 kB\nSwapFree: 1024 kB\n',
        at
      )
    ).toEqual({ at, kind: 'memory', availableMb: 2, swapUsedMb: 3 });
  });

  it('names a process the kernel killed', () => {
    const kernelLog = [
      '[ 917.1] Out of memory: Killed process 4711 (chrome) total-vm:1kB',
      '[ 917.2] Memory cgroup out of memory: Killed process 4712 (Web Content) total-vm:1kB',
      '[ 918.0] chrome[4712]: segfault at 10 ip 00005 sp 00007 error 4',
      '[ 919.0] traps: V8 DefaultWorke[4713] trap int3 ip:55 sp:7f',
    ].join('\n');
    expect(reportLines([], kernelLog)).toEqual([
      'memory: not recorded',
      'kernel: out of memory, killed chrome',
      'kernel: out of memory, killed another process',
      'kernel: segfault in chrome',
      'kernel: trap in another process',
      'browser: not recorded',
    ]);
  });

  it('shows the rest when a line of the record is cut', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'cat21-browser-record-'));
    const cutRecord = path.join(folder, 'record.jsonl');
    writeFileSync(cutRecord, '{"at":"15:01","kind":"started"}\n{"at":"15:0');
    const run = spawnSync(process.execPath, [script, 'report', cutRecord], {
      encoding: 'utf8',
      input: 'a kernel line',
    });
    rmSync(folder, { recursive: true });
    expect(run.stdout).toBe(
      'memory: not recorded\nkernel: ended no process\nbrowser: 1 x started, first 15:01, last 15:01\nin order:\n15:01 started\n1 of the lines of the record cannot be read\n'
    );
  });

  it('says so when nothing was recorded or the kernel log is empty', () => {
    const run = spawnSync(process.execPath, [script, 'report', '/no/such/file'], {
      encoding: 'utf8',
      input: '',
    });
    expect(run.stdout).toBe(
      'memory: not recorded\nkernel: its log could not be read\nbrowser: not recorded\n'
    );
    expect(run.status).toBe(0);
  });
});

/** The lines of a step of the lane, without the ones of the next. */
function step(name: string) {
  const [, text] = readFileSync(workflow, 'utf8').split(`      - name: ${name}\n`);
  if (text === undefined) throw new Error(`The lane has no step ${name}`);
  return text.split(/\n\n|\n {6}- name: /u)[0];
}

describe('the step that runs the tests with the record', () => {
  let folder = '';
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'cat21-browser-record-'));
  });
  afterEach(() => {
    const left = path.join(folder, 'left');
    if (existsSync(left)) process.kill(Number(readFileSync(left, 'utf8')));
    rmSync(folder, { recursive: true });
  });
  /** As a browser can after a crash: it outlives the tests and keeps their errors open. */
  const outlives = 'sleep 60 > /dev/null & echo $! > "$RUNNER_TEMP/left"';

  function program(name: string, lines: string[]) {
    const file = path.join(folder, name);
    writeFileSync(file, ['#!/bin/bash', ...lines, ''].join('\n'));
    chmodSync(file, 0o755);
  }
  /** The command of the step in the shell GitHub runs it in, with tests that end with `status`. */
  function runStep(status: number, atTheEnd = 'true') {
    program('xvfb-run', [
      'echo "1 failed"',
      // Playwright writes its log of the browser only when it is asked to.
      `[ "$DEBUG" != pw:browser ] || echo '${started}' >&2`,
      'echo "Error: the page crashed" >&2',
      `[ "$DEBUG" != pw:browser ] || echo '${ended}' >&2`,
      atTheEnd,
      `exit ${status}`,
    ]);
    return runLane();
  }
  function runLane() {
    const [settings, commands] = step('run-chain-truth-flows').split('        run: |\n');
    const command = commands.replace('${{ matrix.shard }}', '1');
    return spawnSync('bash', ['-e', '-c', command], {
      cwd: extension,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${folder}:${process.env.PATH}`,
        RUNNER_TEMP: folder,
        DEBUG: / DEBUG: (.*)/u.exec(settings)?.[1],
      },
      timeout: 20_000,
    });
  }

  it.each([0, 1, 130])('ends as the tests end: %i', status => {
    expect(runStep(status).status).toBe(status);
  });

  it.each([0, 7])('ends although a process of the tests is left, with %i', status => {
    const run = runStep(status, outlives);
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(status);
    expect(run.stderr).toBe('Error: the page crashed\n\n');
    const kept = readFileSync(path.join(folder, 'browser-record.jsonl'), 'utf8');
    expect(kept).toContain('"kind":"ended","code":"0"');
  });

  const halfLines = [
    ['of the tests', 'no end', 'no end\n'],
    ['of the browser', '  pw:browser [pid=1][err] no', ''],
    ['that starts as the last one', `${lastLine} early`, `${lastLine} early\n`],
    ['that ends as the last one', `early ${lastLine}`, `early ${lastLine}\n`],
  ];
  function expectEndAfter(half: string, left: string) {
    const run = runStep(7, `printf '${half}' >&2; ${outlives}`);
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(7);
    expect(run.stderr).toBe(`Error: the page crashed\n${left}`);
  }

  it.each(halfLines)('ends after half a line %s', (_, half, left) => {
    expectEndAfter(half, left);
  });

  it.each(halfLines)('ends without the record after half a line %s', (_, half, left) => {
    program('node', ['exit 3']);
    expectEndAfter(half, left);
  });

  it('leaves every other line of the tests in the log', () => {
    const { stdout, stderr } = runStep(1);
    expect(stdout).toBe('1 failed\n');
    expect(stderr).toBe('Error: the page crashed\n\n');
    const kept = readFileSync(path.join(folder, 'browser-record.jsonl'), 'utf8');
    expect(kept).toContain('"kind":"started"');
    expect(kept).toContain('"kind":"ended","code":"0"');
  });

  it('looks at the memory again and again', () => {
    runStep(1, 'sleep 2.5');
    const kept = readFileSync(path.join(folder, 'browser-record.jsonl'), 'utf8');
    const looks = kept.split('"kind":"memory"').length - 1;
    // Only Linux says there how much memory is free.
    if (existsSync('/proc/meminfo')) expect(looks).toBeGreaterThan(2);
    else expect(looks).toBe(0);
  });

  const incomplete = '1 failed\n::error::the record of the browser is not complete\n';

  it.each([0, 7])('is red when the record cannot start, with tests that end with %i', status => {
    program('node', ['exit 3']);
    const run = runStep(status, outlives);
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(status || 1);
    expect(run.stdout).toBe(incomplete);
    // What the tests say stays in the log, and the log of the browser stays out of it.
    expect(run.stderr).toBe('Error: the page crashed\n\n');
  });

  it.each([0, 7])('is red when the record cannot be written, with %i', status => {
    mkdirSync(path.join(folder, 'browser-record.jsonl'));
    const run = runStep(status, outlives);
    expect(run.error).toBeUndefined();
    expect(run.status).toBe(status || 1);
    expect(run.stdout).toBe(incomplete);
    expect(run.stderr).toMatch(/^Error: the page crashed\n\nbrowser-record: EISDIR.*\n$/u);
  });

  it('is red when no line of the browser came', () => {
    program('xvfb-run', ['echo "Error: the page crashed" >&2']);
    const run = runLane();
    expect(run.status).toBe(1);
    expect(run.stderr).toBe(
      'Error: the page crashed\n\nbrowser-record: no line of the browser came\n'
    );
  });

  it('shows the record only after a red step', () => {
    const lane = readFileSync(workflow, 'utf8');
    expect(lane.indexOf('- name: show-browser-record')).toBeGreaterThan(
      lane.indexOf('- name: run-chain-truth-flows')
    );
    expect(
      step('show-browser-record')
        .split('\n')
        .map(line => line.trim())
    ).toEqual([
      'if: failure()',
      'working-directory: apps/extension',
      'run: sudo dmesg | node scripts/browser-record.js report "$RUNNER_TEMP/browser-record.jsonl"',
    ]);
  });
});
