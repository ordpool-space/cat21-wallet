/** Each content that was put aside has an entry of its own in the local storage. */
const PUT_ASIDE_PREFIX = 'cat21:put-aside:';

export function isPutAside(name: string) {
  return name.startsWith(PUT_ASIDE_PREFIX);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The fingerprints of the wallets in a state, as far as they can be read. */
function fingerprintsIn(root: unknown) {
  if (!isRecord(root) || !isRecord(root.softwareKeys)) return [];
  const { entities } = root.softwareKeys;
  return isRecord(entities) ? Object.keys(entities) : [];
}

/** The entry that keeps a whole state, so that it can be read again. */
export function stateAside(root: unknown) {
  const name = `${PUT_ASIDE_PREFIX}${crypto.randomUUID()}`;
  return { [name]: { fingerprints: fingerprintsIn(root), content: root } };
}
