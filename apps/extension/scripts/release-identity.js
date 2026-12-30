import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

/** The id of the development build, whose key lies on the computers of the developers. */
const developmentId = 'nbooeiaddbkoiekkahgekialhahgpboe';

/**
 * The public key in the manifest of a released wallet, and the id Chrome makes of it. The stored
 * wallet belongs to that id. Without a key Chrome takes the id from the folder, so a release
 * unpacked in another folder would open without the wallet. Any other build has no such key, so
 * it never reads or writes the stored wallet of a release.
 *
 * `null` stands for "no key is chosen": `check-release.js` refuses every release then.
 */
export const releaseIdentity = null;

/** What a release is built as. */
export const releaseBuild = { browser: 'chromium', environment: 'production', isPreview: false };

/**
 * The key a build gets: the one of a release for the Chromium build of a tag, and none for any
 * other build, which so never reads or writes the stored wallet of a release.
 */
export function releaseKeyOf({ browser, environment, isPreview, isPublishing }, identity) {
  const isRelease = isDeepStrictEqual({ browser, environment, isPreview }, releaseBuild);
  return isPublishing && isRelease ? identity?.key : undefined;
}

/** What is wrong with the identity of a release, one line each. */
export function identityProblems({ key, extensionId }) {
  const problems = [];
  if (extensionIdOf(key) !== extensionId)
    problems.push(`The key of a release gives another id than ${extensionId}`);
  if (extensionId === developmentId)
    problems.push('The key of a release is the one of the development build');
  return problems;
}

/** The id Chrome gives an extension with this key: 32 hex digits of its SHA-256, 0-f as a-p. */
export function extensionIdOf(key) {
  return createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/gu, digit => String.fromCharCode(97 + parseInt(digit, 16)));
}
