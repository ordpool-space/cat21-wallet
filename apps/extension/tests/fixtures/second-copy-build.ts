import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const extension = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dist = path.join(extension, 'dist');
const source = path.join(extension, 'src/shared/storage/second-copy-switch.ts');

/** The constant with its value, as it stands in a script and in the source. */
function switchesIn(file: string) {
  return readFileSync(file, 'utf8').match(/\bconst hasSecondCopy = \w+;/gu) ?? [];
}

/**
 * A copy of the finished build in which the wallet keeps its second copy, whatever
 * `second-copy-switch.ts` says. The text of that constant is changed in the copied scripts, so no
 * option of the build and no line of the source can switch it, and `dist` stays as it is. A build
 * whose constant is not the one of the source is refused.
 */
export function buildWithSecondCopy() {
  const extensionPath = mkdtempSync(path.join(tmpdir(), 'cat21-second-copy-'));
  return {
    extensionPath,
    make() {
      const [inSource] = switchesIn(source);
      const scripts = readdirSync(dist).filter(name => name.endsWith('.js'));
      const inBuild = scripts.flatMap(name => switchesIn(path.join(dist, name)));
      if (inSource === undefined || inBuild.some(text => text !== inSource))
        throw new Error(`The build has ${inBuild.join(' ')}, the source ${inSource}`);
      cpSync(dist, extensionPath, { recursive: true });
      const switchedOn = scripts.filter(name => {
        const file = path.join(extensionPath, name);
        const code = readFileSync(file, 'utf8');
        const changed = code.replace(
          /\bconst hasSecondCopy = false;/gu,
          'const hasSecondCopy = true;'
        );
        if (changed !== code) writeFileSync(file, changed);
        return changed.includes('const hasSecondCopy = true;');
      });
      // The service worker and the windows each have the constant in a script of their own.
      const isInBoth =
        switchedOn.includes('background.js') && switchedOn.some(name => name !== 'background.js');
      if (!isInBoth) {
        throw new Error(
          `The second copy is switched on only in: ${switchedOn.join(', ') || 'none'}`
        );
      }
    },
    remove: () => rmSync(extensionPath, { recursive: true, force: true }),
  };
}
