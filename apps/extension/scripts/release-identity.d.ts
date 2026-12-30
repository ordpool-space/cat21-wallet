/** Types for the identity of a released wallet, read by `release-build.spec.ts`. */
export interface ReleaseIdentity {
  key: string;
  extensionId: string;
}
declare const releaseIdentity: ReleaseIdentity | null;
export { releaseIdentity };
export function extensionIdOf(key: string): string;
