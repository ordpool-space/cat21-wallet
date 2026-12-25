// Segment/Mixpanel libraries are not compatible with extension background
// scripts. This function adds analytics requests to chrome.storage.local so
// that, when opened, an extension frame (that does support analytics) can read
// and fire the requests.
// HACK -- Cat21: one change of the queue at a time, see `appended-lists.ts`. Upstream:
// const queueStore = 'backgroundAnalyticsRequests';
import { ANALYTICS_QUEUE_KEY, changeList } from '@shared/storage/appended-lists';

export async function queueAnalyticsRequest(
  eventName: string,
  properties: Record<string, unknown> = {}
) {
  /* HACK -- Cat21: see the import. Upstream:
  const currentQueue = await chrome.storage.local.get(queueStore);
  const queue = currentQueue[queueStore] ?? [];
  return chrome.storage.local.set({
    [queueStore]: [
      ...queue,
      { eventName, properties: { ...properties, backgroundQueuedMessage: true } },
    ],
  });
  */
  return changeList(ANALYTICS_QUEUE_KEY, queue => [
    ...(Array.isArray(queue) ? queue : []),
    { eventName, properties: { ...properties, backgroundQueuedMessage: true } },
  ]);
}
