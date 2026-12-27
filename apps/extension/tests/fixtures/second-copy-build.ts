import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../dist');

/**
 * A copy of the finished build in which the wallet keeps its second copy, whatever
 * `second-copy-switch.ts` says. The text of that constant is changed in the copied scripts, so no
 * option of the build and no line of the source can switch it, and `dist` stays as it is.
 */
export function buildWithSecondCopy() {
  const extensionPath = mkdtempSync(path.join(tmpdir(), 'cat21-second-copy-'));
  return {
    extensionPath,
    make() {
      cpSync(dist, extensionPath, { recursive: true });
      const switchedOn = readdirSync(extensionPath).filter(name => {
        if (!name.endsWith('.js')) return false;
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
