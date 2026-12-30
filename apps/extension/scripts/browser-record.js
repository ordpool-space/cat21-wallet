/**
 * What a run in the browser leaves behind for a page that crashed: the free memory of each
 * second, when each browser started and ended, and where in Chromium a message comes from. It
 * keeps only what it knows, never the text of a message, so what a page writes, such as an
 * address, a transaction id, an amount or a secret word, stays out of it.
 *
 *   node scripts/browser-record.js record <file>   (the errors of Playwright on stdin)
 *   node scripts/browser-record.js report <file>   (the kernel log on stdin)
 *
 * `record` takes the lines of `DEBUG=pw:browser` out and passes on every other line, up to the
 * line that says the tests have ended. It ends with 2 when the record is not complete.
 */
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/** What Chromium and V8 write when a process ends by a fault. */
const faults = [
  [/^Received signal 4\b/u, 'signal 4 (illegal instruction)'],
  [/^Received signal 5\b/u, 'signal 5 (trap)'],
  [/^Received signal 6\b/u, 'signal 6 (abort)'],
  [/^Received signal 7\b/u, 'signal 7 (bus error)'],
  [/^Received signal 11\b/u, 'signal 11 (segmentation fault)'],
  [/heap out of memory/u, 'JavaScript heap out of memory'],
  [/Last few GCs/u, 'V8 wrote its last garbage collections'],
  [/out of memory/iu, 'out of memory'],
];

const lastLine = 'browser-record: the tests have ended';
const debugLine = /^\s*(?:\S+Z )?pw:browser (.*)$/u;
/** The folders at the top of Chromium's source that its messages come from. */
const folders =
  'apps|base|cc|chrome|components|content|crypto|dbus|device|extensions|google_apis|gpu|headless|' +
  'ipc|media|mojo|net|sandbox|services|skia|sql|storage|third_party|ui|url|v8';
/** Words of at most 20 characters between `_`, `-`, `.` and `/`: shorter than an address or an id. */
const sourceFile = `(?:${folders})(?:[/_.-][a-z0-9]{1,20}){1,20}\\.(?:cc|h|mm)`;
const place = new RegExp(`^(${sourceFile})[:(](\\d{1,5})\\)?$`, 'u');
/** A message of Chromium: what stands in the brackets before its text. */
const message = /^\[[\d:/.]*:(VERBOSE\d|INFO|WARNING|ERROR|FATAL):([^\]]*)\]/u;
const fromBrowser = /^\[pid=\d+\]\[err\] (.*)$/u;
const end = /<process did exit: exitCode=(\d{1,3}|null), signal=(SIG[A-Z]{2,6}|null)>/u;

/** What the browser itself wrote. The text of a page can be in it, so only its place counts. */
function writtenEvent(text, at) {
  const [, severity, from] = message.exec(text) ?? [];
  if (severity !== undefined) {
    const [, file, number] = place.exec(from) ?? [];
    const source = file === undefined ? 'of another place' : `${file}:${number}`;
    return { at, kind: 'message', severity, source };
  }
  const [, what] = faults.find(([pattern]) => pattern.test(text)) ?? [];
  return what === undefined ? { at, kind: 'other' } : { at, kind: 'fault', what };
}

/** What a line of the debug log says, or null for a line that is not of that log. */
export function browserEvent(line, at) {
  const [, text] = debugLine.exec(line) ?? [];
  if (text === undefined) return null;
  const [, written] = fromBrowser.exec(text) ?? [];
  if (written !== undefined) return writtenEvent(written, at);
  const [, code, signal] = end.exec(text) ?? [];
  if (code !== undefined) return { at, kind: 'ended', code, signal };
  if (text.startsWith('<launching>')) return { at, kind: 'starting' };
  if (text.startsWith('<launched>')) return { at, kind: 'started' };
  if (/<gracefully close (?:start|end)>|temporary directories cleanup/u.test(text))
    return { at, kind: 'closing' };
  if (/<(?:will force kill|forcefully close|kill)>/u.test(text)) return { at, kind: 'killed' };
  return { at, kind: 'other' };
}

/** The memory of the machine from the text of `/proc/meminfo`. */
export function memoryEvent(meminfo, at) {
  const megabytes = name => {
    const [, kilobytes] = new RegExp(`^${name}:\\s+(\\d+) kB$`, 'mu').exec(meminfo) ?? [];
    if (kilobytes === undefined) throw new Error(`/proc/meminfo has no ${name}`);
    return Math.round(Number(kilobytes) / 1024);
  };
  return {
    at,
    kind: 'memory',
    availableMb: megabytes('MemAvailable'),
    swapUsedMb: megabytes('SwapTotal') - megabytes('SwapFree'),
  };
}

function eventText(event) {
  if (event.kind === 'ended') return `ended, code ${event.code}, signal ${event.signal}`;
  if (event.kind === 'message') return `${event.severity} ${event.source}`;
  if (event.kind === 'fault') return `FAULT ${event.what}`;
  if (event.kind === 'other') return 'a line this record does not know';
  return event.kind;
}

/** The processes of a run in the browser. The name of any other is not told. */
function processName(name) {
  return ['chrome', 'node', 'Xvfb'].includes(name) ? name : 'another process';
}

/** Each process the kernel ended or saw fail. */
function kernelLines(kernelLog) {
  if (kernelLog.trim() === '') return ['kernel: its log could not be read'];
  const found = kernelLog.split('\n').flatMap(line => {
    const [, killed] = /out of memory: killed process \d+ \(([^)]*)\)/iu.exec(line) ?? [];
    if (killed !== undefined) return [`kernel: out of memory, killed ${processName(killed)}`];
    const [, name, fault] = /(\S+)\[\d+\]:? (segfault|trap|general protection)\b/u.exec(line) ?? [];
    return name === undefined ? [] : [`kernel: ${fault} in ${processName(name)}`];
  });
  return found.length === 0 ? ['kernel: ended no process'] : found;
}

/** The starts, the ends and what went wrong. The other messages stand in the counts only. */
function isInOrder(event) {
  return (
    ['started', 'killed', 'ended', 'fault'].includes(event.kind) ||
    (event.kind === 'message' && event.severity === 'FATAL')
  );
}

/** The record in lines for the log of the run. */
export function reportLines(events, kernelLog) {
  const memory = events.filter(({ kind }) => kind === 'memory');
  const browser = events.filter(({ kind }) => kind !== 'memory');
  const lines = [];
  if (memory.length === 0) lines.push('memory: not recorded');
  else {
    const least = memory.reduce((a, b) => (b.availableMb < a.availableMb ? b : a));
    const swap = Math.max(...memory.map(({ swapUsedMb }) => swapUsedMb));
    lines.push(
      `memory: from ${memory[0].at} to ${memory[memory.length - 1].at}, ` +
        `least available ${least.availableMb} MB at ${least.at}, most swap used ${swap} MB`
    );
  }
  lines.push(...kernelLines(kernelLog));
  if (browser.length === 0) return [...lines, 'browser: not recorded'];
  const kinds = new Map();
  for (const event of browser) {
    const text = eventText(event);
    const { count, first } = kinds.get(text) ?? { count: 0, first: event.at };
    kinds.set(text, { count: count + 1, first, last: event.at });
  }
  for (const [text, { count, first, last }] of kinds)
    lines.push(`browser: ${count} x ${text}, first ${first}, last ${last}`);
  const inOrder = browser.filter(isInOrder);
  return [...lines, 'in order:', ...inOrder.map(event => `${event.at} ${eventText(event)}`)];
}

async function record(file) {
  const now = () => new Date().toISOString();
  const problems = new Set();
  // Whatever goes wrong with the record, the lines of the tests still go to the log.
  function keep(eventOf) {
    try {
      fs.appendFileSync(file, `${JSON.stringify(eventOf())}\n`);
    } catch (error) {
      problems.add(error.message);
    }
  }
  function lookAtMemory() {
    // Only Linux has it, which the runners are.
    if (fs.existsSync('/proc/meminfo'))
      keep(() => memoryEvent(fs.readFileSync('/proc/meminfo', 'utf8'), now()));
  }
  lookAtMemory();
  const timer = setInterval(lookAtMemory, 1000);
  let sawBrowser = false;
  for await (const line of createInterface({ input: process.stdin })) {
    if (line === lastLine) break;
    const event = browserEvent(line, now());
    if (event === null) process.stderr.write(`${line}\n`);
    else {
      sawBrowser = true;
      keep(() => event);
    }
  }
  clearInterval(timer);
  // Whoever holds the pipe open does not keep this process.
  process.stdin.destroy();
  // An xvfb-run that mixes the errors into the output takes the lines past this record.
  if (!sawBrowser) problems.add('no line of the browser came');
  for (const problem of problems) process.stderr.write(`browser-record: ${problem}\n`);
  if (problems.size > 0) process.exitCode = 2;
}

function report(file) {
  const events = [];
  let unreadable = 0;
  const kept = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  for (const line of kept.filter(text => text !== '')) {
    try {
      events.push(JSON.parse(line));
    } catch {
      // A full disk cuts a line. The others still tell what happened.
      unreadable += 1;
    }
  }
  const lines = reportLines(events, fs.readFileSync(0, 'utf8'));
  if (unreadable > 0) lines.push(`${unreadable} of the lines of the record cannot be read`);
  console.log(lines.join('\n'));
}

// Either path can lead through a link.
if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
) {
  const [, , command, file] = process.argv;
  if (!file || (command !== 'record' && command !== 'report')) {
    console.error('browser-record.js record|report <file>');
    process.exit(1);
  }
  if (command === 'record') await record(file);
  else report(file);
}
