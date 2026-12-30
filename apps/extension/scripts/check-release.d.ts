/** Types for the check of a release, read by `release-build.spec.ts`. */
import type { ReleaseIdentity } from './release-identity';

interface Release {
  tag: string;
  packageVersion: string;
  manifest: Record<string, unknown>;
  identity: ReleaseIdentity | null;
  notes: string | null;
}
export function releaseProblems(release: Release): string[];
