/** Types for the identity of a released wallet, read by `release-build.spec.ts`. */
export interface ReleaseIdentity {
  key: string;
  extensionId: string;
}
interface Build {
  browser: string;
  environment: string;
  isPreview: boolean;
}
declare const releaseIdentity: ReleaseIdentity | null;
declare const releaseBuild: Build;
export { releaseBuild, releaseIdentity };
export function releaseKeyOf(
  build: Build & { isPublishing: boolean },
  identity: ReleaseIdentity | null
): string | undefined;
export function identityProblems(identity: ReleaseIdentity): string[];
export function extensionIdOf(key: string): string;
