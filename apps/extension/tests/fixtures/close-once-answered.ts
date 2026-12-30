import { type BrowserContext, type Page, type Request, expect } from '@playwright/test';

/** How long a page asks nothing before its requests count as done. */
const quietMs = 500;

interface OpenRequests {
  open: Set<Request>;
  changedAt: number;
}
const requestsOf = new WeakMap<Page | BrowserContext, OpenRequests>();

/**
 * Follows the requests of the context's pages, the open ones and every later one,
 * and what the service worker posts: it sends a transaction for the window.
 */
export function followRequests(context: BrowserContext) {
  context.pages().forEach(follow);
  context.on('page', follow);
  followWorkerPosts(context);
}

function followWorkerPosts(context: BrowserContext) {
  if (requestsOf.has(context)) return;
  const requests: OpenRequests = { open: new Set(), changedAt: Date.now() };
  requestsOf.set(context, requests);
  function remove(request: Request) {
    if (requests.open.delete(request)) requests.changedAt = Date.now();
  }
  context.on('request', request => {
    if (!request.serviceWorker() || request.method() !== 'POST') return;
    requests.open.add(request);
    requests.changedAt = Date.now();
  });
  context.on('requestfailed', remove);
  context.on('response', response => remove(response.request()));
}

/**
 * What `read` finds on a page that may close itself at any moment, or undefined once it has.
 * An error of a page that is still open stays one.
 */
export async function unlessClosed<T>(page: Page, read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (!page.isClosed()) throw error;
    return undefined;
  }
}

function follow(page: Page) {
  if (requestsOf.has(page)) return;
  const requests: OpenRequests = { open: new Set(), changedAt: Date.now() };
  requestsOf.set(page, requests);
  function remove(request: Request) {
    requests.open.delete(request);
    requests.changedAt = Date.now();
  }
  page.on('request', request => {
    requests.open.add(request);
    requests.changedAt = Date.now();
  });
  page.on('requestfailed', remove);
  // The answer ends a request, and not `requestfinished`: the browser finishes
  // one with `cache-control: no-store` only once the page has read its body,
  // which a page that needs the status alone never does.
  page.on('response', async response => {
    // The live-net guard reads this too, and cannot once the page is closed. A page that
    // closed itself meanwhile has nothing left to wait for.
    await unlessClosed(page, () => response.serverAddr());
    remove(response.request());
  });
}

/**
 * Waits until exactly the requests of these methods are open, the page's own and
 * the posts of the service worker, and no other follows.
 */
export async function waitForOpenRequests(page: Page, methods: string[]) {
  const own = requestsOf.get(page);
  const posts = requestsOf.get(page.context());
  if (!own || !posts) throw new Error('followRequests has to run before the page opens');
  await expect
    .poll(
      () => ({
        open: [...own.open, ...posts.open].map(request => request.method()),
        isQuiet: Date.now() - Math.max(own.changedAt, posts.changedAt) >= quietMs,
      }),
      { timeout: 15_000 }
    )
    .toEqual({ open: methods, isQuiet: true });
}

/**
 * Closes a page once no request of it is open, and no post of the service worker.
 * A request that is under way when its page closes loses its route: the browser
 * starts it itself and cancels it, so the net log lists it as tried and not answered.
 */
export async function closeOnceAnswered(page: Page) {
  await waitForOpenRequests(page, []);
  await page.close();
}

/**
 * Moves the page's clock on once no request of it is open. The clock moves the
 * time limit of a request too, so a read under way in a jump of minutes ends as
 * one that got no answer.
 */
export async function passTime(page: Page, ticks: number | string) {
  await waitForOpenRequests(page, []);
  await page.clock.fastForward(ticks);
}
