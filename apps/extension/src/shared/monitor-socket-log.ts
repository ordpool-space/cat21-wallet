/**
 * The WebSocket URLs the transaction monitor has tried to open in this
 * scope, kept on the scope under `monitorSocketLogKey`. The e2e fixture reads
 * the list from the service worker at teardown and fails a test whose monitor
 * tried a host outside the test environment: Playwright neither sees nor
 * routes a service worker's WebSocket, so this list is how a test learns of
 * one.
 */

/** @knipignore -- read by the e2e fixture, which knip does not scan. */
export const monitorSocketLogKey = 'cat21MonitorSockets';

/** Starts the scope's list empty, so a reader can tell "no socket" from "no list". */
export function startMonitorSocketLog(scope: object = globalThis) {
  if (!Array.isArray(Reflect.get(scope, monitorSocketLogKey))) {
    Reflect.set(scope, monitorSocketLogKey, []);
  }
}

/** Adds `url` to the scope's list, every attempt, a failed one included. */
export function recordMonitorSocket(url: string, scope: object = globalThis) {
  const list: unknown = Reflect.get(scope, monitorSocketLogKey);
  if (Array.isArray(list)) list.push(url);
  else Reflect.set(scope, monitorSocketLogKey, [url]);
}
