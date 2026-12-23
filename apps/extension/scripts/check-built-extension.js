/**
 * Checks a production build of the extension, the folder the zip is packed
 * from: which pages it has, that its manifest is the one generate-manifest.js
 * gives for the named build and names files that are there, that the licence
 * texts are in it, that no text names Leather unlisted and that text uses the
 * font of the system.
 *
 *   node scripts/check-built-extension.js <build> [folder]
 *
 * The build is named by its browser and what it is for, `chromium-production`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import { finishedManifest } from './generate-manifest.js';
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
/** Every family a text of the build may ask for. */
const fontFamilies = new Set([
  'Fira Code',
  // The font of the system, and the names systems give it.
  ...['system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'Helvetica Neue'],
  ...['Arial', 'sans-serif', 'monospace', 'inherit'],
  // What packages fall back to on a system that has it. None brings a file.
  ...['ui-sans-serif', 'Ubuntu', 'Cantarell', 'Noto Sans', 'Helvetica', 'Times New Roman', 'Times'],
  ...['ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'Consolata'],
  ...['Liberation Mono', 'Courier New', 'Courier', 'Inter', 'DM Sans'],
  ...['Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Noto Color Emoji'],
]);
const quotedFamily = String.raw`\\*["'][A-Za-z][^"'\\\n]*\\*["']`;
/** A variable, with what stands for it when it is not set. */
const variable = String.raw`var\(\s*--[\w-]+\s*(?:,[^()]*)?\)`;
const family = String.raw`(?:${quotedFamily}|${variable}|-?[A-Za-z][\w-]*(?: [\w-]+)*(?![\w(-]))`;
/** `font-family` or a variable of a style sheet or a picture, `fontFamily` of a script with a text. */
const fontFamily = new RegExp(
  String.raw`(?:(?:font-family|--[\w-]*font[\w-]*)\s*:\s*|font-family=(?=["'])|fontFamily["']?\s*:\s*(?=["'\x60]))["'\x60]?(${family}(?:\s*,\s*${family})*)`,
  'gu'
);

/** The families after the size, and the line height, of the shorthand `font`. */
const fontShorthand = new RegExp(
  String.raw`(?<![\w-])font["']?\s*[:=]\s*["'\x60]?[^;{}"'\x60\n]*?(?<![\w-])[\d.]+(?:[a-z]+|%)(?:\s*/\s*[\w.%]+)?\s+(${family}(?:\s*,\s*${family})*)`,
  'gu'
);

/** The families `text` asks for that are not on the list. */
function otherFamilies(text) {
  const asked = [...text.matchAll(fontFamily), ...text.matchAll(fontShorthand)].flatMap(
    ([, names]) =>
      names
        .replace(/var\(\s*--[\w-]+|\)/gu, '')
        .split(',')
        .map(name => name.replace(/[\\"'`]/gu, '').trim())
  );
  return [...new Set(asked)].filter(name => name !== '' && !fontFamilies.has(name));
}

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
    for (const name of otherFamilies(text))
      problems.push(`${file} asks for a font that is not on the list: ${name}`);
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

/** Every build there is; a preview is a production build. */
const builds = Object.fromEntries(
  ['chromium', 'firefox'].flatMap(browser => [
    [`${browser}-production`, { browser, environment: 'production', isPreview: false }],
    [`${browser}-preview`, { browser, environment: 'production', isPreview: true }],
    [`${browser}-development`, { browser, environment: 'development', isPreview: false }],
  ])
);

/**
 * Whether the written manifest is, field for field, the finished one of the build `name`.
 * Its version is the only thing taken from the file.
 */
export function manifestProblems(folder, name) {
  if (!Object.hasOwn(builds, name))
    return [`Name the build that is expected: ${Object.keys(builds).join(', ')}`];
  const file = path.join(folder, 'manifest.json');
  if (!fs.existsSync(file)) return [];
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  const isFinished =
    typeof written.version === 'string' &&
    written.version !== '' &&
    isDeepStrictEqual(written, finishedManifest(written.version, builds[name]));
  return isFinished ? [] : [`The manifest is not the one generate-manifest.js gives for ${name}`];
}

// Either path can lead through a link.
if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
) {
  const [, , build, checked = 'dist'] = process.argv;
  const folder = path.resolve(checked);
  const problems = [...manifestProblems(folder, build), ...checkBuiltExtension(folder)];
  if (fs.existsSync(folder)) problems.push(...miscountedExceptions(folder));
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`${folder} is a complete ${build} build`);
}
