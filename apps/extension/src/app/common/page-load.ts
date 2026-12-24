/**
 * Names the time since this page was loaded or last unlocked. The browser keeps what a page
 * was opened with over a reload, but not this: a page that pays knows by it whether its
 * content was made since then.
 */
let pageLoad = crypto.randomUUID();
let isUnlockedHere = false;

export function currentPageLoad(): string {
  return pageLoad;
}

/** The password was entered on this page: what was made before belongs to the time before. */
export function noteUnlockedHere() {
  pageLoad = crypto.randomUUID();
  isUnlockedHere = true;
}

/** Why content is from before: the wallet was locked, or the page was only loaded again. */
export function whyFromBefore(): 'locked' | 'reloaded' {
  return isUnlockedHere ? 'locked' : 'reloaded';
}
