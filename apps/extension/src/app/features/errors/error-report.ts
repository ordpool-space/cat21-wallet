/* HACK -- Cat21: what the crash page shows and copies. People paste it into a
   public issue, so it is made of a fixed list and nothing of the error's own
   words is in it. */

/** The names an error may have in a report; any other name is "Error". */
const knownErrorNames = [
  'AbortError',
  'AggregateError',
  'BidReadTimeoutError',
  'BitcoinError',
  'Cat21AskPublishError',
  'DataCloneError',
  'Error',
  'EvalError',
  'InvalidStateError',
  'KeyAccessError',
  'ModeResolverError',
  'NetworkError',
  'NoServerError',
  'NotAllowedError',
  'NotFoundError',
  'QuotaExceededError',
  'RangeError',
  'ReferenceError',
  'RelayTimeoutError',
  'SecurityError',
  'ServerRefusedError',
  'SignerError',
  'SpendLedgerError',
  'SyntaxError',
  'TimeoutError',
  'TypeError',
  'URIError',
  'ZodError',
];

/** How each browser names itself; the more specific name first. */
const browsers = [
  { name: 'Edge', mark: 'Edg' },
  { name: 'Opera', mark: 'OPR' },
  { name: 'Firefox', mark: 'Firefox' },
  { name: 'Chrome', mark: 'Chrome' },
];

function readBrowser(userAgent: string) {
  for (const { name, mark } of browsers) {
    const version = new RegExp(`\\b${mark}/(\\d{1,4}(?:\\.\\d{1,6}){0,3})`, 'u').exec(
      userAgent
    )?.[1];
    if (version) return `${name} ${version}`;
  }
  return 'unknown';
}

/** The scripts of the build, as webpack names them. */
const scriptPattern =
  '(?:index|background|content-script|inpage|decryption-worker|browser-polyfill|\\d{1,5}|\\d{1,5}\\.[0-9a-f]{8}\\.chunk)\\.js';
const placePattern = new RegExp(`^${scriptPattern}:\\d{1,7}:\\d{1,7}$`, 'u');

/**
 * The place a frame names, without the function: a function can take its name
 * from data, an object's key for one.
 */
function readFrame(line: string, bundleUrl: string) {
  const [, named, unnamed] = /^ {4}at (?:.* \((.+)\)|(\S+))$/u.exec(line) ?? [];
  const url = named ?? unnamed;
  if (!url?.startsWith(bundleUrl)) return [];
  const place = url.slice(bundleUrl.length);
  return placePattern.test(place) ? [`    at ${place}`] : [];
}

/**
 * The lines after the message. A stack that does not begin with one word and
 * the message as it is now has no known end of the message, so none is read.
 */
function readStackAfterMessage({ message, stack }: Error) {
  if (typeof message !== 'string' || typeof stack !== 'string') return [];
  const header = /^\w*/u.exec(stack)?.[0] ?? '';
  const start = message === '' ? `${header}\n` : `${header}: ${message}\n`;
  return stack.startsWith(start) ? stack.slice(start.length).split('\n') : [];
}

interface ErrorReportContext {
  version: string;
  userAgent: string;
  /** Where the scripts of the build are, with the slash at the end. */
  bundleUrl: string;
}

/** The type of the error, the versions and the places in our own scripts. */
export function buildErrorReport(
  error: unknown,
  { version, userAgent, bundleUrl }: ErrorReportContext
) {
  const isError = error instanceof Error;
  const name = isError ? knownErrorNames.find(known => known === error.name) : undefined;
  return [
    name ?? 'Error',
    `Wallet ${version}`,
    `Browser ${readBrowser(userAgent)}`,
    ...(isError ? readStackAfterMessage(error).flatMap(line => readFrame(line, bundleUrl)) : []),
  ].join('\n');
}
