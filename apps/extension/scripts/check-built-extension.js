/**
 * Checks a production build of the extension, the folder the zip is packed
 * from: which pages it has, that its manifest names files that are there, that
 * the licence texts are in it, that no text names Leather unlisted and that text uses the font
 * of the system.
 *
 *   node scripts/check-built-extension.js [folder]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { leathersNameIn, miscountedExceptions } from './leathers-name-in-build.js';

/** The pages people open. The page of the test builds is not one of them. */
const pages = ['action-popup.html', 'index.html', 'popup.html'];
const extension = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
/** The licence texts of the build and where each comes from. */
const licences = {
  'licenses/cat21-wallet.txt': path.join(extension, '../../LICENSE'),
  'licenses/fira-code.txt': path.join(extension, 'public/licenses/fira-code.txt'),
};
const testBuildMarks = [
  'debug.html',
  'decrypt-mnemonic-form',
  'window.debug =',
  'keepNotificationsOff',
];

/** Beside the font of the system the build has Fira Code, and no other font. */
const fontFile = /\.(?:woff2?|[ot]tf|eot)$/u;
const fontsOfBuild = ['FiraCode-Medium.woff2', 'FiraCode-Retina.woff2'];
const otherFonts = /Diatype|Marche(?![a-z])/u;

/** Every file the manifest names by its path. */
function filesOfManifest(value) {
  if (typeof value === 'string')
    return /^[\w./-]+\.(?:html|js|png|svg)$/u.test(value) ? [value] : [];
  if (typeof value === 'object' && value !== null)
    return Object.values(value).flatMap(filesOfManifest);
  return [];
}

/** What is wrong with the build in `folder`, one line each. */
export function checkBuiltExtension(folder) {
  if (!fs.existsSync(folder)) return [`There is no build at ${folder}`];
  const files = fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.relative(folder, path.join(entry.parentPath, entry.name)));
  const problems = [];

  const builtPages = files.filter(file => file.endsWith('.html')).sort();
  if (builtPages.join() !== pages.join())
    problems.push(`The pages are ${builtPages.join(', ')}, not ${pages.join(', ')}`);
  for (const file of files) {
    if (/(?:^|\/)debug\./u.test(file)) problems.push(`${file} belongs to the test builds`);
    problems.push(...leathersNameIn(folder, file));
    if (fontFile.test(file) && !fontsOfBuild.includes(path.basename(file)))
      problems.push(`${file} is not the font of the build`);
    if (!/\.(?:css|html|js|json|map)$/u.test(file)) continue;
    const text = fs.readFileSync(path.join(folder, file), 'utf8');
    for (const mark of testBuildMarks)
      if (text.includes(mark)) problems.push(`${file} names ${mark}`);
    const font = otherFonts.exec(text)?.[0];
    if (font) problems.push(`${file} names a font of its own: ${font}`);
  }

  for (const [file, source] of Object.entries(licences))
    if (
      !files.includes(file) ||
      !fs.readFileSync(path.join(folder, file)).equals(fs.readFileSync(source))
    )
      problems.push(`${file} is not the licence text`);

  if (!files.includes('manifest.json')) return [...problems, 'The manifest is missing'];
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
  for (const file of new Set(filesOfManifest(manifest)))
    if (!files.includes(path.normalize(file)))
      problems.push(`The manifest names ${file}, which is not in the build`);
  return problems;
}

// Either path can lead through a link.
if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
) {
  const folder = path.resolve(process.argv[2] ?? 'dist');
  const problems = checkBuiltExtension(folder);
  if (fs.existsSync(folder)) problems.push(...miscountedExceptions(folder));
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`${folder} is complete`);
}
