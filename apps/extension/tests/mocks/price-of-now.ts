/**
 * A captured answer of ordpool's price API as the server gives it now: every `time` in it moves by
 * the span from `capturedAt` (Unix seconds) to now. The wallet shows no price that was taken more
 * than three hours ago. Prices and the spans between them stay as they were captured.
 */
export function asAnsweredNow(body: string, capturedAt: number): string {
  const span = Math.floor(Date.now() / 1000) - capturedAt;
  return body.replace(/"time":(\d+)/gu, (_, time: string) => `"time":${Number(time) + span}`);
}
