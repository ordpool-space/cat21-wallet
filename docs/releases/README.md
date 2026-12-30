# How a version is released

The notes of each version are in this folder, in `<version>.md`. The text stands beside the download on GitHub.

1. The number in `apps/extension/package.json` and the notes in `docs/releases/<version>.md` are on `main`, and every check there is green.
2. The tag `cat21-v<version>` is set only on a commit of `main` that contains `scripts/check-release.js` of the extension, and only after the security review has released that commit by its full SHA. A tag starts the workflow of its own commit, so a tag on an older commit runs an older workflow.
3. The pushed tag starts `.github/workflows/extension:trusted-build.yml`. It refuses a tag that is not on `main` or has a release already, a number that differs between tag, `package.json` and manifest, missing notes, and a build without the key of a release. Then it makes a draft.
4. The security review compares the SHA-256, the manifest and the attestation of the draft, and looks into the ZIP.
5. The maintainer says yes, and the draft is published.

A published file is never replaced, and its tag is never moved. A correction gets a number of its own.

A run of the workflow by hand makes a build to look at: a random number stands behind the version, it has no key of a release, and there is no draft.
