/**
 * Types for the manifest generator, read by `architecture.spec.ts`. Only the
 * fields a spec reads are named; the rest of the manifest is `unknown`.
 */
interface GeneratedManifest {
  host_permissions: string[];
  content_security_policy: { extension_pages: string };
  [field: string]: unknown;
}

export default function generateManifest(packageVersion: string): GeneratedManifest;
