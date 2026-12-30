import type pino from 'pino';

// HACK -- Cat21: one change of the log at a time, see `appended-lists.ts`.
import { type LogEntry, isLogEntry, logEntryOf } from './log-entry';
import { LOGS_KEY, changeList } from './storage/appended-lists';

/* HACK -- Cat21: a line has only what `log-entry.ts` names. Upstream:
type LogItem = [ts: string, level: string, message: string, ...other: any];
*/
type LogItem = LogEntry;

const maxLogLength = 2_000;

/* HACK -- Cat21: named where its removal is. Upstream:
const logStorageKey = 'logs';
*/
const logStorageKey = LOGS_KEY;

function getStorageAdapter() {
  return chrome.storage.local;
}

function truncateLogToMaxSize(logs: LogItem[]) {
  if (logs.length <= maxLogLength) return logs;
  return logs.slice(0, maxLogLength);
}

export async function getLogSizeInBytes(): Promise<number> {
  return new Promise(resolve =>
    getStorageAdapter().getBytesInUse([logStorageKey], bytes => resolve(bytes))
  );
}

export async function clearBrowserStorageLogs(): Promise<void> {
  /* HACK -- Cat21: see `changeList`. Upstream:
  return new Promise(resolve => getStorageAdapter().set({ [logStorageKey]: [] }, () => resolve()));
  */
  return changeList(LOGS_KEY, () => []);
}

/* HACK -- Cat21: a stored line is not checked here and can have another form. Upstream:
export async function getLogsFromBrowserStorage(): Promise<LogItem[]> {
*/
export async function getLogsFromBrowserStorage(): Promise<unknown[]> {
  return new Promise(resolve =>
    getStorageAdapter().get([logStorageKey], ({ logs }) => resolve(Array.isArray(logs) ? logs : []))
  );
}

export async function copyLogsToClipboard(): Promise<void> {
  const logs = await getLogsFromBrowserStorage();
  await navigator.clipboard.writeText(JSON.stringify(logs, null, 2));
}

/** A stored line of another form can hold what is not stored. */
function linesToKeep(logs: unknown): LogItem[] {
  return Array.isArray(logs) ? logs.filter(isLogEntry) : [];
}

/**
 * Removes the stored lines of another form, such as those an earlier version of the wallet
 * wrote. In the same turn as the writing of a line, so none that is written meanwhile is lost.
 */
export async function removeLinesOfAnotherForm(): Promise<void> {
  await changeList(LOGS_KEY, logs => {
    if (logs === undefined) return null;
    const kept = linesToKeep(logs);
    return Array.isArray(logs) && kept.length === logs.length ? null : kept;
  }).catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error('The lines of the log were not looked through', error);
  });
}

/* HACK -- Cat21: nobody reads the line it stored, and there is none when it fails. Upstream:
export async function appendLogToBrowserStorage(logEvent: pino.LogEvent): Promise<LogItem> {
*/
export async function appendLogToBrowserStorage(logEvent: pino.LogEvent): Promise<void> {
  /* HACK -- Cat21: read in `changeList`. Upstream:
  const logs = await getLogsFromBrowserStorage();
  */
  /* HACK -- Cat21: whatever a call passes, no address, no amount, no transaction and no words of
     a server are stored. Upstream:
  const { ts, level, messages } = logEvent;
  const formattedLogItem = [new Date(ts).toISOString(), level.label, ...messages] as LogItem;
  */
  /* HACK -- Cat21: one that fails is told on the console, and the next line has its turn. Upstream:
  return new Promise(resolve =>
    getStorageAdapter().set(
      { [logStorageKey]: truncateLogToMaxSize([formattedLogItem, ...logs]) },
      () => resolve(formattedLogItem)
    )
  );
  */
  await changeList(LOGS_KEY, logs =>
    truncateLogToMaxSize([
      // Made in here, so an argument that throws when it is read ends this line alone.
      logEntryOf(logEvent),
      ...linesToKeep(logs),
    ])
  ).catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error('A line of the log was not stored', error);
  });
}
