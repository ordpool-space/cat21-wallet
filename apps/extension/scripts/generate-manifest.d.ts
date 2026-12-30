/**
 * Types for the manifest generator, read by the specs. Only the
 * fields a spec reads are named; the rest of the manifest is `unknown`.
 */
interface GeneratedManifest {
  host_permissions: string[];
  content_security_policy: { extension_pages: string };
  [field: string]: unknown;
}

export default function generateManifest(packageVersion: string): GeneratedManifest;

interface Build {
  browser: string;
  environment: string;
  isPreview: boolean;
  /** Left out for every build that is not a release. */
  releaseKey?: string;
}

export function finishedManifest(packageVersion: string, build: Build): GeneratedManifest;
