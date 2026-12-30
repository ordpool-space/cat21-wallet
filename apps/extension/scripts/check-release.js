/**
 * Checks before a release is made that its tag, `package.json` and the finished manifest have the
 * same number, that the build has the identity of a release, and that its notes are written.
 *
 *   node scripts/check-release.js <tag> [folder]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { finishedManifest } from './generate-manifest.js';
import { extensionIdOf, releaseIdentity } from './release-identity.js';

const extension = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** What is wrong with the release, one line each. `notes` is the text of its notes, or null. */
export function releaseProblems({ tag, packageVersion, manifest, identity, notes }) {
  const [, version] = /^cat21-v(\d+\.\d+\.\d+)$/u.exec(tag) ?? [];
  if (version === undefined) return [`The tag ${tag} is not cat21-v and a number like 1.2.3`];
  const problems = [];
  if (packageVersion !== version)
    problems.push(`package.json says ${packageVersion}, the tag ${version}`);
  if (manifest.version !== version)
    problems.push(`The manifest says ${manifest.version}, the tag ${version}`);
  if (notes === null || notes.trim() === '')
    problems.push(`docs/releases/${version}.md is missing or empty`);
  if (identity === null) return [...problems, 'No key is chosen for releases'];
  if (extensionIdOf(identity.key) !== identity.extensionId)
    problems.push(`The key of a release gives another id than ${identity.extensionId}`);
  const release = finishedManifest(version, {
    browser: 'chromium',
    environment: 'production',
    isPreview: false,
    releaseKey: identity.key,
  });
  if (!isDeepStrictEqual({ ...manifest, version }, release))
    problems.push('The manifest is not the one of a release');
  return problems;
}

// Either path can lead through a link.
if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
) {
  const [, , tag = '', folder = 'dist'] = process.argv;
  const notes = path.join(extension, `../../docs/releases/${tag.replace('cat21-v', '')}.md`);
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const problems = releaseProblems({
    tag,
    packageVersion: read(path.join(extension, 'package.json')).version,
    manifest: read(path.join(path.resolve(folder), 'manifest.json')),
    identity: releaseIdentity,
    notes: fs.existsSync(notes) ? fs.readFileSync(notes, 'utf8') : null,
  });
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`${tag} can be released`);
}
