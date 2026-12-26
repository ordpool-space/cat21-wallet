/**
 * What a window shows as one text, for a comparison: the same content gives the
 * same text at every render. A price in another currency and a remaining time do
 * not belong in it, because they change by themselves.
 */
export function textOfShown(shown: readonly unknown[]): string {
  return JSON.stringify(shown, (_, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value
  );
}
