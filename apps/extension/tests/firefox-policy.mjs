// The built Firefox extension in Firefox, driven through geckodriver with plain
// fetch: restore a wallet, lock it, unlock it, and list what the policy of the
// extension blocked. Usage: node firefox-policy.mjs <dist folder> <geckodriver>
// Firefox reaches no server: its proxy is a port nobody listens on.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { resolve } from 'node:path';

const [dist, geckodriver] = [resolve(process.argv[2]), process.argv[3]];
const manifest = JSON.parse(readFileSync(`${dist}/manifest.json`, 'utf8'));
const addonId = manifest.browser_specific_settings.gecko.id;
const uuid = '11111111-2222-4333-8444-555555555555';
const page = `moz-extension://${uuid}/index.html`;
const password = 'a long pass word 21';
// The public BIP39 test phrase of BIP84 and BIP86.
const phrase = [...Array(11).fill('abandon'), 'about'];
const port = 4545;
const driver = `http://127.0.0.1:${port}`;
const sleep = ms => new Promise(done => setTimeout(done, ms));

const gecko = spawn(geckodriver, ['--port', String(port), '--allow-system-access'], {
  stdio: 'inherit',
});
let session = '';

async function call(method, path, body) {
  const response = await fetch(`${driver}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${value.error}: ${value.message}`);
  return value;
}
const inSession = (method, path, body) => call(method, `/session/${session}${path}`, body);
const run = (script, args = []) => inSession('POST', '/execute/sync', { script, args });

async function until(what, read, limitMs = 60_000) {
  const end = Date.now() + limitMs;
  let last;
  while (Date.now() < end) {
    try {
      const value = await read();
      if (value) return value;
      last = 'not there';
    } catch (error) {
      last = error.message;
    }
    await sleep(200);
  }
  const shown = await run('return location.href + "\\n" + document.body.innerText.slice(0, 600)');
  throw new Error(`waited for ${what}: ${last}\nthe page shows ${shown}`);
}

const byTestId = id => ({ using: 'css selector', value: `[data-testid="${id}"]` });
async function element(id) {
  const found = await until(id, () => inSession('POST', '/element', byTestId(id)));
  return Object.values(found)[0];
}
// A click or a text is tried again while the element is covered or drawn anew.
const click = (id, limitMs) =>
  until(`a click on ${id}`, async () => {
    const found = await element(id);
    if (!(await inSession('GET', `/element/${found}/enabled`))) return false;
    await inSession('POST', `/element/${found}/click`);
    return true;
  }, limitMs);
const type = (id, text) =>
  until(`text in ${id}`, async () => {
    const found = await element(id);
    await inSession('POST', `/element/${found}/clear`);
    await inSession('POST', `/element/${found}/value`, { text });
    return true;
  });

/** Every message of the browser's own console and of the extension's consoles. */
async function browserLog() {
  await inSession('POST', '/moz/context', { context: 'chrome' });
  try {
    return await run(`
      const stored = Cc['@mozilla.org/consoleAPI-storage;1'].getService(Ci.nsIConsoleAPIStorage);
      return {
        browser: Services.console.getMessageArray().map(m => ({
          text: m.message ?? String(m),
          at: m instanceof Ci.nsIScriptError ? m.timeStamp : 0,
        })),
        pages: stored.getEvents().map(e => e.level + ' ' + e.filename + ' ' +
          Array.from(e.arguments ?? [], a => typeof a === 'object' ? '[object]' : String(a)).join(' ')),
      };`);
  } finally {
    await inSession('POST', '/moz/context', { context: 'content' });
  }
}
const isPolicyLine = ({ text }) => /Content-Security-Policy|CSP/u.test(text);

/** Where a line of the built bundle comes from: its text, and file and line in the source. */
function origin(text) {
  const [, file, line] = /moz-extension:\/\/[\w-]+\/([\w.-]+\.js)" line: (\d+)/u.exec(text) ?? [];
  if (!file || !existsSync(`${dist}/${file}`)) return { built: 'no line of the bundle' };
  const written = readFileSync(`${dist}/${file}`, 'utf8').split('\n')[line - 1] ?? '';
  const column = written.length - written.trimStart().length;
  const entry = existsSync(`${dist}/${file}.map`)
    ? new SourceMap(JSON.parse(readFileSync(`${dist}/${file}.map`, 'utf8'))).findEntry(line - 1, column)
    : {};
  return {
    built: `${file}:${line}`,
    text: written.trim().slice(0, 160),
    source: `${entry.originalSource}:${(entry.originalLine ?? -1) + 1}`,
  };
}
/** zod asks once whether it may compile, and reads its schemas without that when it may not. */
const isZodProbe = ({ text = '', source = '' }) =>
  text.startsWith('new F("")') && source.includes('zod');

const startedAt = Date.now();
const seconds = at => ((at - startedAt) / 1000).toFixed(1);

/** The errors of queries that were pending when the store was written, with their times. */
async function countRedacted(when) {
  const at = (await browserLog()).browser
    .filter(({ text }) => text.includes('Error: redacted'))
    .map(({ at }) => at);
  console.log(
    `REDACTED ${when}, at ${seconds(Date.now())} s: ${at.length}` +
      (at.length > 0 ? `, from ${seconds(Math.min(...at))} s to ${seconds(Math.max(...at))} s` : '')
  );
}

/**
 * What the form itself holds, which decides about the button: read from React's
 * tree, as counts. The fields show the page's own copy of a word, so they can be
 * right while the form's value is not.
 */
const formState = () =>
  run(
    `const found = document.querySelector('[data-testid="sign-in-btn"]');
     const button = found?.wrappedJSObject ?? found;
     const key = button && Object.keys(button).find(k => k.startsWith('__reactFiber$'));
     for (let node = key && button[key]; node; node = node.return) {
       const form = node.memoizedProps?.value;
       if (!form?.touched || !form?.errors || !form?.values) continue;
       const words = arguments[0];
       return JSON.stringify({
         touched: Object.keys(form.touched).length,
         errors: Object.keys(form.errors).join(),
         values: Object.values(form.values).filter(v => v !== '').length,
         asTyped: words.filter((word, i) => form.values[String(i + 1)] === word).length,
         isValid: form.isValid, dirty: form.dirty, isValidating: form.isValidating });
     }
     return 'the form was not found in the tree';`,
    [phrase]
  );
/** Names which of the reasons for the button to be off holds (mnemonic-form.tsx). */
async function whyOff() {
  const state = await formState();
  if (!state.startsWith('{')) return state;
  const { touched, errors, values, asTyped, isValid } = JSON.parse(state);
  const reasons = [
    touched === 0 && 'no field was left (no blur reached the form)',
    values === 0 && 'the form has no value',
    !isValid && `the form is not valid: errors at ${errors || 'none'}, ${asTyped} of ${values} words as typed`,
  ].filter(Boolean);
  return reasons.join('; ') || 'none of the three reasons, the button is on';
}

/** Counts what reaches the page while the words are typed. */
const watchTyping = () =>
  run(`const seen = { focusin: 0, focusout: 0, input: 0 };
    for (const name of Object.keys(seen)) document.addEventListener(name, () => {
      seen[name] += 1;
      document.documentElement.dataset.seen = JSON.stringify(seen);
    }, true);`);
/** The button and how many fields are filled, never what is in them. */
const signInState = () =>
  run(
    `const fields = [...document.querySelectorAll('[data-testid^="mnemonic-input-"]')];
     const button = document.querySelector('[data-testid="sign-in-btn"]');
     return JSON.stringify({
       button: button && { disabled: button.disabled, ariaDisabled: button.getAttribute('aria-disabled'),
         ariaBusy: button.getAttribute('aria-busy'), text: button.textContent },
       fields: fields.length,
       filled: fields.filter(f => f.value !== '').length,
       asTyped: arguments[0].filter((word, i) => fields[i]?.value === word).length,
       types: [...new Set(fields.map(f => f.type))],
       hasError: document.querySelector('[data-testid="sign-in-seed-error"]') !== null,
       seen: document.documentElement.dataset.seen, hasFocus: document.hasFocus(),
       active: document.activeElement?.dataset?.testid ?? document.activeElement?.tagName });`,
    [phrase]
  );

/** Runs in the browser itself, not in a page. */
async function inBrowser(script, args) {
  await inSession('POST', '/moz/context', { context: 'chrome' });
  try {
    return await run(script, args);
  } finally {
    await inSession('POST', '/moz/context', { context: 'content' });
  }
}
/** Every tab, and which one is in front. */
const tabs = () =>
  inBrowser(`const { gBrowser } = Services.wm.getMostRecentWindow('navigator:browser');
    return gBrowser.tabs.map(tab => ({
      url: tab.linkedBrowser.currentURI.spec.slice(0, 80), inFront: tab === gBrowser.selectedTab }));`);
const copy = text =>
  inBrowser(
    `Cc['@mozilla.org/widget/clipboardhelper;1'].getService(Ci.nsIClipboardHelper).copyString(arguments[0]);`,
    [text]
  );
/** Control and V, as the browser gets them from a keyboard. */
const pressPaste = () =>
  inSession('POST', '/actions', {
    actions: [{ type: 'key', id: 'keyboard', actions: [
      { type: 'keyDown', value: '\uE009' }, { type: 'keyDown', value: 'v' },
      { type: 'keyUp', value: 'v' }, { type: 'keyUp', value: '\uE009' },
    ] }],
  });

async function openSignIn() {
  await inSession('POST', '/url', { url: page });
  await inSession('POST', '/refresh');
  await click('sign-in-link');
  await element('mnemonic-input-1');
}
/** Types the words on a page opened anew, and says whether the button came on. */
async function typeWords(where) {
  await openSignIn();
  await watchTyping();
  for (const [index, word] of phrase.entries()) {
    await type(`mnemonic-input-${index + 1}`, word);
    console.log(`${where} after word ${index + 1} ${await formState()}`);
  }
  const button = await element('sign-in-btn');
  const isOn = await until(`the button ${where}`, () => inSession('GET', `/element/${button}/enabled`), 5_000)
    .catch(() => false);
  console.log(`${where} ${await signInState()}`);
  console.log(`${where} BUTTON ${isOn ? 'on' : `off because ${await whyOff()}`}`);
  return { isOn, hasFocus: await run('return document.hasFocus()') };
}
/** What a page left alone does for 5 s: focus events, and the longest time it did not answer. */
async function idle(where) {
  await run(`const seen = { focus: 0, blur: 0, visibilitychange: 0, longestGapMs: 0 };
    for (const name of ['focus', 'blur', 'visibilitychange'])
      window.addEventListener(name, () => { seen[name] += 1; }, true);
    let last = performance.now();
    window.setInterval(() => {
      const now = performance.now();
      seen.longestGapMs = Math.max(seen.longestGapMs, Math.round(now - last));
      last = now;
      document.documentElement.dataset.idle = JSON.stringify(seen);
    }, 50);`);
  await sleep(5_000);
  console.log(`LEFT ALONE FOR 5 s, ${where}: ${await run('return document.documentElement.dataset.idle')}`);
}

let failure = null;
try {
  await driverStarted(() => call('GET', '/status').then(({ ready }) => ready));
  const { sessionId, capabilities } = await call('POST', '/session', {
    capabilities: {
      alwaysMatch: {
        browserName: 'firefox',
        proxy: { proxyType: 'manual', httpProxy: '127.0.0.1:9', sslProxy: '127.0.0.1:9' },
        'moz:firefoxOptions': {
          args: ['-headless'],
          prefs: {
            'extensions.webextensions.uuids': JSON.stringify({ [addonId]: uuid }),
            'network.proxy.allow_hijacking_localhost': true,
          },
        },
      },
    },
  });
  session = sessionId;
  console.log(`TESTED Firefox ${capabilities.browserVersion}, geckodriver ${capabilities['moz:geckodriverVersion']}`);
  console.log(`POLICY ${manifest.content_security_policy.extension_pages}`);
  await inSession('POST', '/moz/addon/install', { path: dist, temporary: true });
  await until('the wallet page', async () => {
    await inSession('POST', '/url', { url: page });
    return (await inSession('GET', '/url')).startsWith(page);
  });
  // The installed wallet opens its page in a tab of its own, in front of the one driven here.
  await until('the tab the wallet opens', async () => (await tabs()).length > 1, 20_000).catch(
    ({ message }) => console.log(`NO SECOND TAB ${message.split('\n')[0]}`)
  );

  // The same words typed twice, and only the tab in front differs.
  console.log(`TABS ${JSON.stringify(await tabs())}`);
  const behind = await typeWords('BEHIND');
  await inSession('POST', '/window', { handle: await inSession('GET', '/window') });
  console.log(`TABS ${JSON.stringify(await tabs())}`);
  const inFront = await typeWords('IN FRONT');
  console.log(`PAIR ${JSON.stringify({ behind, inFront })}`);
  await idle('sign-in page in front');
  if (!inFront.isOn) throw new Error('the button stays off for the tab in front, see IN FRONT');
  if (behind.isOn || behind.hasFocus || !inFront.hasFocus)
    throw new Error('the focus does not explain the button, see PAIR');
  await click('sign-in-btn', 10_000);
  await element('set-or-enter-password-input');
  console.log('OK typed words lead on');

  await openSignIn();
  await run(`document.querySelector('[data-testid="mnemonic-input-1"]').addEventListener('paste', e => {
    document.documentElement.dataset.pasted = String(e.clipboardData.getData('text').length);
  }, true);`);
  // An event built in the page carries no text here: ClipboardEventInit of Firefox has no clipboardData.
  await run(
    `const data = new DataTransfer();
     data.setData('text/plain', arguments[0]);
     document.querySelector('[data-testid="mnemonic-input-1"]')
       .dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));`,
    [phrase.join(' ')]
  );
  console.log(`PASTE BUILT IN THE PAGE carries ${await run('return document.documentElement.dataset.pasted')} characters`);
  await copy(phrase.join(' '));
  await click('mnemonic-input-1');
  await pressPaste();
  await until('the page after the paste', async () => {
    await inSession('POST', '/element', byTestId('set-or-enter-password-input'));
    return true;
  }, 10_000).catch(async error => {
    console.log(`PASTED ${await signInState()}`);
    throw error;
  });
  console.log(`PASTE BY KEYS carries ${await run('return document.documentElement.dataset.pasted')} characters`);
  console.log('OK pasted key leads on without the button');
  await countRedacted('after the words');
  await type('set-or-enter-password-input', password);
  await click('set-password-btn');
  await element('current-account-display-name');
  console.log('OK restored');

  await click('settings-menu-trigger');
  await click('settings-lock');
  await element('password-input');
  console.log('OK locked');

  await type('password-input', password);
  await click('unlock-wallet-btn');
  await element('current-account-display-name');
  console.log('OK unlocked');
  await countRedacted('after the unlock');
  await idle('unlocked wallet in front');
  await sleep(45_000);
  await countRedacted('45 s later, nothing done');

  // Everything the wallet did so far, before the control below adds its own line.
  const before = await browserLog();
  const blocked = before.browser.filter(isPolicyLine);
  console.log(`BLOCKED BY A POLICY ${blocked.length}`);
  for (const line of blocked)
    console.log(`  ${seconds(line.at)} s ${line.text}\n    ${JSON.stringify(origin(line.text))}`);
  console.log('KEY STRETCHED IN THE WORKER');
  for (const line of before.pages.filter(l => l.includes('Key stretch'))) console.log(`  ${line}`);
  console.log('ERRORS NAMING THE EXTENSION');
  for (const line of before.browser.filter(l => l.text.includes(uuid) && !isPolicyLine(l)))
    console.log(`  ${seconds(line.at)} s ${line.text.slice(0, 300)}`);

  // Control: the list above can only be trusted if a blocked request shows in it.
  await run(`const i = new Image(); i.src = 'https://node.example.org/control.png'; document.body.append(i);`);
  await until('the control line', async () =>
    (await browserLog()).browser.some(l => isPolicyLine(l) && l.text.includes('node.example.org'))
  );
  console.log('OK control: a blocked picture shows in the list');
  if (blocked.some(({ text }) => text.includes(uuid) && !isZodProbe(origin(text))))
    throw new Error('the policy blocked something of the wallet, see the list');
} catch (error) {
  failure = error;
  console.log(`FAILED ${error.message}`);
  if (session) for (const line of (await browserLog()).browser.slice(-60)) {
    console.log(`  log ${seconds(line.at)} s ${line.text.slice(0, 900)}`);
    if (isPolicyLine(line)) console.log(`    ${JSON.stringify(origin(line.text))}`);
  }
} finally {
  if (session) await inSession('DELETE', '');
  gecko.kill();
}
process.exitCode = failure ? 1 : 0;

/** Waits for geckodriver, before there is a page to describe. */
async function driverStarted(read) {
  for (let i = 0; i < 100; i += 1) {
    if (await read().catch(() => false)) return;
    await sleep(200);
  }
  throw new Error('geckodriver did not start');
}
