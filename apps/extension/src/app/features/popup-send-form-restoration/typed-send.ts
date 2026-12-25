/** What stands in the form of a send while it is shown. */
let typed: object | null = null;

export function keepTypedSend(entries: object) {
  typed = entries;
}
export function forgetTypedSend() {
  typed = null;
}
export function typedSend() {
  return typed;
}
