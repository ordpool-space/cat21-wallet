/**
 * Every text of a production build that names Leather, in any spelling, except
 * the ones listed here with the reason they stay. It reads the finished files,
 * so it sees what a rule on the source cannot: a text that comes with a
 * package, a style sheet, the manifest.
 *
 * The counts below are exact. A new version of ordpool-sdk or of another
 * package can move, add or drop such a text, and the check of the build is red
 * until the entry's count fits: read the new text, then set the number.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const realLeather = 'speaks of the real Leather, and means it';
const provider = 'the name sites find the provider of Leather by, which this wallet answers to';
const host = 'a host name or a link target, no text on a screen';
const internal = 'an internal name, no screen shows it';
const stacks = 'goes with the Stacks removal';
const website = "content of Leather's website, in the bundle through a package, on no screen";
const sdk = 'a text of ordpool-sdk on other wallets, for sites';
const signIn = "the message Leather's sign-in signs, not used by this wallet";
const anyNumber = 'any number';
const wordLists = 'a word in the lists of the password meter';

/**
 * [how a text reads, why it stays, how often each part of the build says it]. A string is the whole
 * text, an expression names its form. Another place that says it changes the number.
 */
const exceptions = [
  [
    /^CAT-21 wallet speaks Leather's Bitcoin interface, so it works with Bitcoin sites/u,
    realLeather,
    { contentScript: 1 },
  ],
  ['CAT-21 wallet: This site is connecting to Leather.', realLeather, { contentScript: 1 }],
  [
    /^Both wallets are active right now, so CAT-21 wallet gives way to Leather\./u,
    realLeather,
    { contentScript: 1 },
  ],
  ['LeatherProvider', provider, { pages: 1, background: 1, inpage: 1 }],
  [/^(?:The provider object is deprecated\. )?Use `?LeatherProvider\b/u, provider, { inpage: 4 }],
  ['Unable to set LeatherProvider', provider, { inpage: 1 }],
  [/^WARNING: Legacy request to CAT-21 wallet detected/u, provider, { inpage: 1 }],
  ['https://leather.io/install-extension', sdk, { pages: 1, background: 1 }],
  [/^https:\/\/leather\.io\/?$/u, sdk, { pages: 3, background: 3 }],
  [/^Alby does not support per-input signing yet/u, sdk, { pages: 4, background: 4 }],
  [
    /^Desktop extension only\. Ordinals and BRC-20 are supported\./u,
    sdk,
    { pages: 2, background: 2 },
  ],
  ['Leather signs one input index per call (multiInput: chain)', sdk, { pages: 2, background: 2 }],
  [/^(?:https:\/\/)?(?:staging\.)?api\.leather\.io$/u, host, { pages: 3, background: 3 }],
  [
    /^(?:https:\/\/)?(?:app\.|app\.staging\.|earn\.)?leather\.io$/u,
    host,
    { pages: 5, background: 2 },
  ],
  [/^https:\/\/leather\.io\/(?:contact|learn)$/u, host, { pages: 2, background: 2 }],
  ['https://leather.gitbook.io/developers', host, { pages: 1, background: 1 }],
  [/^https:\/\/chromewebstore\.google\.com\/detail\/leather\//u, host, { pages: 1, background: 1 }],
  [
    /^https:\/\/leather-bitcoin-balances\.wallet-6d1\.workers\.dev\//u,
    host,
    { pages: 1, background: 1 },
  ],
  ['https://leather.quicknode-ipfs.com/ipfs/', host, { pages: 1, background: 1 }],
  [
    /^https:\/\/leather\.gitbook\.io\/guides(?:\/transactions\/(?:fees|nonces))?$/u,
    stacks,
    { pages: 3, background: 1 },
  ],
  [/^https:\/\/leather\.io\/guides(?:\/send-stacks-from-app)?$/u, stacks, { pages: 2 }],
  ['https://app.leather.io/support', website, { pages: 1 }],
  ['Leather Lounge', website, { pages: 1 }],
  [/^Sign in to Leather\b/u, signIn, { pages: 2, background: 2 }],
  // The bare name stands with what it is given to, so a screen that says it is none of these.
  ['label: Leather', sdk, { pages: 2, background: 2 }],
  ['name: Leather', provider, { pages: 1, background: 1 }],
  [
    'policyName: Leather',
    'the name of the policy a Ledger device is asked to register',
    { pages: 1 },
  ],
  [
    /^(?:X-Partner|x-partner|set|stringAsciiCV): Leather$/u,
    'the client in a request',
    { pages: 4, background: 3 },
  ],
  [
    /^(?:prefix|walletProvider|a name of an enum): leather$/iu,
    internal,
    { pages: 10, background: 6 },
  ],
  ['Leather API (', internal, { pages: 1, background: 1 }],
  [
    /^Leather(?:ApiError|Lettermark|LogomarkIcon|LettermarkIcon)$/u,
    internal,
    { pages: 3, background: 1 },
  ],
  [/^No LeatherNetwork set, use LeatherQueryProvider/u, internal, { pages: 1 }],
  [/^VaultReducer generated Leather detected/u, internal, { pages: 1 }],
  [/^@leather\.io\/[\w-]+:?$/u, internal, { pages: 1, background: 1 }],
  [/^webpackChunk_leather_io_/u, internal, anyNumber],
  [
    /^(?:leather-io|leather-provider|leather-session)$/u,
    internal,
    { pages: 2, background: 1, contentScript: 1 },
  ],
  [/^leather-api-[a-z\d-]+$/u, internal, { pages: 30, background: 30 }],
  [/^(?:cat21LeatherNoticeHidden|data-cat21-leather-notice)$/u, internal, { contentScript: 2 }],
  [/^\{"\$schema":"\.\/wallet-config\.schema\.json"/u, internal, { pages: 1 }],
  [/^(?:[^\s,]+,){200}/u, wordLists, { pages: 3 }],
];

/** The scripts with a name of their own. The bundler splits the rest, the pages, as it likes. */
const parts = {
  'background.js': 'background',
  'content-script.js': 'contentScript',
  'inpage.js': 'inpage',
};

function exceptionOf(text) {
  return exceptions.find(([form]) => (typeof form === 'string' ? form === text : form.test(text)));
}

/** A style sheet, as a file or as a text of the script that puts it into the page. */
function isStyleSheet(text) {
  return /\.leather-/u.test(text) && /\{[^}]*:[^}]*\}/u.test(text);
}

/** The text without the class names and variables of the style sheet, which begin with `leather-`. */
function withoutStyleNames(text) {
  // A text in quotes is one the style sheet shows, so it stays as it is. A
  // quote behind a backslash is part of a class name.
  if (isStyleSheet(text))
    return text.replace(
      /(?<!\\)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(?<=--|\.|\\:)leather-(?=[\w\\-])/gu,
      (_name, quoted) => quoted ?? ''
    );
  return text
    .replace(/--leather-[\w-]/gu, '')
    .replace(/(?<=^|[\s:.\]>&~+])leather-[a-z\d]+(?:-[a-z\d]+)*(?:_|--)/giu, '');
}

/** The bare name with what it is given to: a property, a function, an enum. */
function withItsPlace(node, parent) {
  if (!/^leather$/iu.test(node.text)) return node.text;
  if (ts.isPropertyAssignment(parent) && parent.initializer === node)
    return `${parent.name.text}: ${node.text}`;
  if (ts.isCallExpression(parent)) {
    const called = parent.expression;
    return `${ts.isPropertyAccessExpression(called) ? called.name.text : called.text}: ${node.text}`;
  }
  // `Type[Type["Name"] = 1] = "Name"` and `Type["Name"] = "name"`.
  if (ts.isElementAccessExpression(parent)) return `a name of an enum: ${node.text}`;
  if (ts.isBinaryExpression(parent) && ts.isElementAccessExpression(parent.left))
    return `a name of an enum: ${node.text}`;
  return node.text;
}

/** The texts a script holds: its literals, the parts of its templates, its expressions. */
function textsOfScript(file, source) {
  const texts = [];
  function visit(node, parent) {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node) ||
      ts.isRegularExpressionLiteral(node)
    )
      texts.push(withItsPlace(node, parent));
    ts.forEachChild(node, child => visit(child, node));
  }
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS));
  return texts;
}

/** The texts of the file `name` that name Leather. */
function textsNaming(folder, name) {
  if (!/\.(?:css|html|js|json)$/u.test(name)) return [];
  const source = fs.readFileSync(path.join(folder, name), 'utf8');
  if (!/leather/iu.test(source)) return [];
  const texts = name.endsWith('.js') ? textsOfScript(name, source) : [source];
  return texts.map(text => withoutStyleNames(text).trim()).filter(text => /leather/iu.test(text));
}

/** The texts of the file `name` of the build in `folder` that name Leather without an exception. */
export function leathersNameIn(folder, name) {
  if (/leather/iu.test(name)) return [`${name} is a file of Leather by its name`];
  return textsNaming(folder, name)
    .filter(text => !exceptionOf(text))
    .map(text => {
      const at = Math.max(0, text.search(/leather/iu) - 40);
      return `${name} names Leather: ${text.slice(at, at + 100).replace(/\s+/gu, ' ')}`;
    });
}

/** The exceptions the build in `folder` does not say as often as listed, one line each. */
export function miscountedExceptions(folder) {
  const said = new Map(exceptions.map(exception => [exception, {}]));
  for (const name of fs.readdirSync(folder, { recursive: true })) {
    const part = parts[name] ?? 'pages';
    for (const text of textsNaming(folder, name)) {
      const counts = said.get(exceptionOf(text));
      if (counts) counts[part] = (counts[part] ?? 0) + 1;
    }
  }
  return exceptions.flatMap(exception => {
    const [form, , listed] = exception;
    const counts = said.get(exception);
    if (listed === anyNumber)
      return Object.keys(counts).length > 0 ? [] : [`No text reads ${form}`];
    return ['pages', ...Object.values(parts)].flatMap(part =>
      (counts[part] ?? 0) === (listed[part] ?? 0)
        ? []
        : [`${form} is listed ${listed[part] ?? 0} times for ${part}, found ${counts[part] ?? 0}`]
    );
  });
}
