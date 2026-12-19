/** The first letter of the requesting site's host name, or of the text given. */
export function requesterInitial(requester: string): string {
  const host = URL.canParse(requester) ? new URL(requester).hostname : requester;
  return host
    .replace(/^www\./u, '')
    .charAt(0)
    .toUpperCase();
}
