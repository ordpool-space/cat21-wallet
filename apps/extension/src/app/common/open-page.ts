/**
 * HACK -- Cat21: which page the window shows. A component or a step that ends later knows only the
 * page it began on, and a person may have opened another one since.
 */
export function openPath() {
  return window.location.hash.slice(1).split('?')[0] || '/';
}

/** Whether this is still the open entry of the history: `key` of the location of a page. */
export function isOpenEntry(key: string) {
  return window.history.state?.key === key;
}
