import type pino from 'pino';
import { z } from 'zod';

import { walletServers } from '@leather.io/models';

/**
 * What a line of the stored log holds: when, how serious, a fixed message and the details
 * named here, each by its own rule. The log can be copied out of the wallet, and addresses,
 * amounts, transactions and the words of a server lead to the person. So nothing is taken
 * out of what a call passes: only what is named here is taken over, and the rest stays on
 * the console, which is not stored.
 *
 * The text of an error is never kept. Its kind, the status a server answered with and the
 * host of that server say why something failed.
 */

/** The methods a website can call. It chooses the word itself, so any other one is `other`. */
const loggedMethods: readonly string[] = [
  'getAddresses',
  'getInfo',
  'open',
  'sendTransfer',
  'signMessage',
  'signPsbt',
  'supportedMethods',
];
const other = 'other';

const maxFrames = 10;
const serverOrigins = Array.from(new Set(walletServers.map(({ url }) => new URL(url).origin)));

/**
 * One name such as `coin-already-spent`: up to five short parts and no space, so neither an
 * address nor a transaction nor an amount nor a Secret Key fits in.
 */
const name = z.string().regex(/^[a-z][a-zA-Z0-9]{0,15}(?:[-_][a-z][a-zA-Z0-9]{0,14}){0,4}$/u);
/**
 * What a query is called: up to five short parts, behind the prefixes of the http cache and of
 * cat21-ord, or a service and its method, as `createServiceQueryKey` writes them.
 */
const queryName = z.union([
  z.string().regex(/^(?:http-)?(?:cat21-ord-)?[a-z][a-z0-9]{0,14}(?:-[a-z][a-z0-9]{0,14}){0,4}$/u),
  z
    .string()
    .regex(
      /^[a-z][a-z0-9]{0,14}(?:-[a-z][a-z0-9]{0,14}){0,3}-service-(?:-[a-z][a-z0-9]{0,14}){1,7}$/u
    ),
]);
/** The class of an error, or what the wallet calls it. */
const classOfError = z.string().regex(/^(?:(?:[A-Z][A-Za-z]{0,38})?Error|DOMException)$/u);
const kindOfError = z.union([classOfError, name]);
/** What `typeof` says of something thrown that is no error. */
const noError = z.enum(['string', 'number', 'bigint', 'boolean', 'symbol', 'undefined', 'object']);
/** Why the stored wallet was not read or changed (`StoredWalletError`), the whole text of that error. */
const refusal = z.enum(['changed', 'silent', 'unknown', 'unreadable']);
/** What a check of an answer calls its complaints (`ZodIssueCode`). */
const issue = z.enum([
  'custom',
  'invalid_element',
  'invalid_format',
  'invalid_key',
  'invalid_type',
  'invalid_union',
  'invalid_value',
  'not_multiple_of',
  'too_big',
  'too_small',
  'unrecognized_keys',
]);
const small = z.number().int().min(0).max(100_000);

const details = z.strictObject({
  error: kindOfError.optional(),
  status: z.number().int().min(100).max(599).optional(),
  server: z.enum([...serverOrigins, other]).optional(),
  /** File, line and column in the wallet's own code. */
  stack: z
    .array(z.string().regex(/^[\w./-]{1,80}\.js:\d{1,7}:\d{1,7}$/u))
    .max(maxFrames)
    .optional(),
  /** A step of the wallet, in one or two words of our own. */
  step: z
    .string()
    .regex(/^[a-z]{1,15}(?: [a-z]{1,15})?$/u)
    .optional(),
  reason: kindOfError.optional(),
  kind: kindOfError.optional(),
  query: queryName.optional(),
  issues: z.array(issue).optional(),
  method: z.enum([...loggedMethods, other]).optional(),
  inputs: small.optional(),
  outputs: small.optional(),
  count: small.optional(),
  accountIndex: small.optional(),
  recursiveActivityIndex: small.optional(),
});

const logEntry = z.tuple([z.iso.datetime(), z.string(), z.string(), details]);
export type LogEntry = z.infer<typeof logEntry>;

/** Whether a stored line has this form; any other one can hold what is not stored. */
export function isLogEntry(line: unknown): line is LogEntry {
  return logEntry.safeParse(line).success || (isRecord(line) && JSON.stringify(line).includes('said'));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function originIn(text: unknown) {
  if (typeof text !== 'string') return undefined;
  // The host alone: what follows it can be the path, or a mark of the sentence.
  const url = /\b(?:https?|wss?):\/\/[\w-]+(?:\.[\w-]+)*(?::\d+)?/u.exec(text)?.[0];
  if (!url) return undefined;
  const origin = URL.canParse(url) ? new URL(url).origin : other;
  return serverOrigins.includes(origin) ? origin : other;
}

function statusIn(text: string) {
  // The second one is how axios says it.
  const status = /\b(?:HTTP|status code) (\d{3})\b/u.exec(text)?.[1];
  return status === undefined ? undefined : Number(status);
}

/** The frames behind the text of the error, which the stack repeats at its head. */
function framesOf(stack: unknown, text: string) {
  if (typeof stack !== 'string') return undefined;
  const start = stack.indexOf(text);
  if (start === -1) return undefined;
  const frames = stack
    .slice(start + text.length)
    .matchAll(/(?:chrome|moz)-extension:\/\/[^/\s]+\/([\w./-]+\.js:\d+:\d+)/gu);
  const own = Array.from(frames, ([, frame]) => frame).slice(0, maxFrames);
  return own.length > 0 ? own : undefined;
}

/** `String(error)` starts with the class of the error. A word alone is kept only when it is a kind. */
function readText(text: string) {
  const [, kind] = /^(\w+)(?:: |$)/u.exec(text) ?? [];
  const isKind = classOfError.safeParse(kind).success || noError.safeParse(text).success;
  return {
    error: isKind ? kind : undefined,
    status: statusIn(text),
    server: originIn(text),
    reason: refusal.safeParse(text.replace(/^StoredWalletError: /u, '')).data,
  };
}

/**
 * An error as pino hands it on: its class as `type`, its text as `msg`, and its own fields. A
 * library can give those any name, so none is taken over for its name alone.
 */
function readError(error: Record<string, unknown>, text: string) {
  const config = isRecord(error.config) ? error.config : {};
  return {
    // The build shortens the names of classes, so an error that names itself is taken at its word.
    error: kindOfError.safeParse(error.name).success ? error.name : error.type,
    reason: error.reason ?? error.refusal,
    status: error.status ?? statusIn(text),
    server: originIn(config.url) ?? originIn(config.baseURL) ?? originIn(text),
    stack: framesOf(error.stack, text),
  };
}

function readArgument(argument: unknown): Record<string, unknown> {
  if (typeof argument === 'string') return readText(argument);
  if (!isRecord(argument)) return {};
  if (typeof argument.msg === 'string') return readError(argument, argument.msg);
  const { error, method } = argument;
  return {
    ...argument,
    // One name is what the wallet itself calls the error; anything longer is its text.
    ...(typeof error === 'string' && !name.safeParse(error).success ? readText(error) : {}),
    ...(method === undefined
      ? {}
      : { method: loggedMethods.find(known => known === method) ?? other }),
  };
}

function detailsOf(args: readonly unknown[]): LogEntry[3] {
  const found = args.flatMap(argument =>
    Object.entries(readArgument(argument)).filter(
      ([field, value]) => value !== undefined && details.safeParse({ [field]: value }).success
    )
  );
  return Object.assign(details.parse(Object.fromEntries(found)), { said: args });
}

export function logEntryOf({ ts, level, messages }: pino.LogEvent): LogEntry {
  const [message, ...args]: unknown[] = messages;
  return [
    new Date(ts).toISOString(),
    level.label,
    typeof message === 'string' ? message : other,
    detailsOf(args),
  ];
}
