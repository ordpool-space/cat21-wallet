import type pino from 'pino';

// HACK -- Cat21: one change of the log at a time, see `appended-lists.ts`.
import { LOGS_KEY, changeList } from './storage/appended-lists';

type LogItem = [ts: string, level: string, message: string, ...other: any];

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

export async function getLogsFromBrowserStorage(): Promise<LogItem[]> {
  return new Promise(resolve =>
    getStorageAdapter().get([logStorageKey], ({ logs }) => resolve(Array.isArray(logs) ? logs : []))
  );
}

export async function copyLogsToClipboard(): Promise<void> {
  const logs = await getLogsFromBrowserStorage();
  await navigator.clipboard.writeText(JSON.stringify(logs, null, 2));
}

export async function appendLogToBrowserStorage(logEvent: pino.LogEvent): Promise<LogItem> {
  /* HACK -- Cat21: read in `changeList`. Upstream:
  const logs = await getLogsFromBrowserStorage();
  */
  const { ts, level, messages } = logEvent;
  const formattedLogItem = [new Date(ts).toISOString(), level.label, ...messages] as LogItem;
  /* HACK -- Cat21: one that fails is told on the console, and the next line has its turn. Upstream:
  return new Promise(resolve =>
    getStorageAdapter().set(
      { [logStorageKey]: truncateLogToMaxSize([formattedLogItem, ...logs]) },
      () => resolve(formattedLogItem)
    )
  );
  */
  await changeList(LOGS_KEY, logs =>
    truncateLogToMaxSize([formattedLogItem, ...(Array.isArray(logs) ? logs : [])])
  ).catch((error: unknown) => {
    // eslint-disable-next-line no-console
    console.error('A line of the log was not stored', error);
  });
  return formattedLogItem;
}
