import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

// The content script runs in every frame of a tab and forwards each JSON-RPC message to its own
// window. A `chrome.tabs.sendMessage(tabId, message)` without `{ documentId }` therefore reaches
// every frame of the tab, foreign iframes included. A documentId names the one document that
// asked; after its frame navigates, an answer addressed to it reaches nothing. Every answer to a
// page goes through `sendMessageToOriginatingFrame`, the one place that calls
// `chrome.tabs.sendMessage`.

const srcRoot = resolve('./src');
const helperFile = 'shared/messaging/send-message-to-originating-frame.ts';

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return listSourceFiles(path);
    if (!/\.tsx?$/u.test(entry) || /\.spec\.tsx?$/u.test(entry)) return [];
    return [path];
  });
}

// Drops block comments and whole-line `//` comments, so a call quoted in a HACK marker does not count.
function liveCode(source: string) {
  return source
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .split('\n')
    .filter(line => !line.trim().startsWith('//'))
    .join('\n');
}

describe('answers to a page reach only the requesting frame', () => {
  test('no source file outside the helper calls chrome.tabs.sendMessage', () => {
    const offenders = listSourceFiles(srcRoot)
      .filter(file => relative(srcRoot, file) !== helperFile)
      .filter(file => /chrome\.tabs\.sendMessage\b/u.test(liveCode(readFileSync(file, 'utf8'))))
      .map(file => relative(srcRoot, file))
      .sort();

    expect(offenders).toEqual([]);
  });

  test('the helper passes the documentId, and only it, to chrome.tabs.sendMessage', () => {
    const helper = liveCode(readFileSync(join(srcRoot, helperFile), 'utf8'));
    expect(helper).toMatch(
      /chrome\.tabs\.sendMessage\(\s*tabId,\s*message,\s*\{\s*documentId\s*\}\s*\)/u
    );
    expect(helper).not.toMatch(/frameId/u);
  });

  test('the comment filter keeps a live call and drops a commented one', () => {
    const probe = [
      '/* chrome.tabs.sendMessage(tabId, message) */',
      '  // chrome.tabs.sendMessage(tabId, message);',
      'void chrome.tabs.sendMessage(tabId, message);',
    ].join('\n');
    expect(liveCode(probe).match(/chrome\.tabs\.sendMessage\(/gu)).toHaveLength(1);
  });
});
