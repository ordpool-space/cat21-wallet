import { unique, uniqueBy } from 'remeda';

import { type AssetTarget, targetReasons } from './asset-destination';
import type { AssetOnTheWay, AssetsAtRisk, AssetsInfo, NamedKind } from './assets-on-the-way';

/** A piece of a sentence; an address stands apart, because it is shown shortened and opens on a tap. */
export type TextPart = string | { address: string };
type FormatAmount = (amount: bigint) => string;

const maxNamedAssets = 3;
const unknownBesideNames = 'whatever else is on this coin';

/** Up to this many addresses, or scripts without one, are told one by one; more as a count. */
const maxNamedTakers = 3;

/** The words for the scripts without an address that one place of a text names. */
type NameScripts = (scripts: string[]) => string;

/**
 * "a script without an address" where the assets of a coin go to one. Where they go to more,
 * each has its number, in the order of the outputs: "script 2 without an address", "scripts 1
 * and 3 without an address". The number depends on the coin alone, so every line and the tick
 * of its box call a script the same.
 */
function scriptNamer(assets: AssetOnTheWay[]): NameScripts {
  const inOrder = assets
    .flatMap(({ targets }) => targets)
    .sort((x, y) => (x.output?.vout ?? 0) - (y.output?.vout ?? 0));
  const ofCoin = scriptsOf(inOrder);
  return scripts => {
    if (ofCoin.length === 1) return 'a script without an address';
    const named = ofCoin.flatMap((script, index) => (scripts.includes(script) ? [index + 1] : []));
    if (named.length === 1) return `script ${named[0]} without an address`;
    if (named.length > maxNamedTakers) return `${named.length} scripts without an address`;
    return `scripts ${named.slice(0, -1).join(', ')} and ${named.at(-1)} without an address`;
  };
}

interface Named {
  name: string;
  kind: NamedKind;
}

function isUnknown({ kind }: Named): boolean {
  return kind === 'unknown';
}

/**
 * "A", "A and B", "A, B and C", "A, B, C and 4 more". Where it counts, what may not stand
 * behind the count comes first: every cat, which takes one of the three places, and the one
 * entry for many rare sats. "12 cats" take one place and always come first. Content nobody
 * could name always stands at the end, with "else" beside a name, also one in another part of
 * the sentence (`isBesideNames`).
 */
function listOf(assets: Named[], isBesideNames = false): string {
  const known = assets.filter(asset => !isUnknown(asset));
  const cats = known.filter(({ kind }) => kind === 'cat' || kind === 'many-cats');
  const isCatsFirst = known.some(({ kind }) => kind === 'many-cats');
  const many = known.filter(({ kind }) => kind === 'many-rare-sats');
  const countable = known.filter(({ kind }) => kind === 'other');
  const places = Math.max(0, maxNamedAssets - cats.length);
  const rest = countable.length - places;
  const others = known.filter(asset => !cats.includes(asset));
  const whole = isCatsFirst ? [...cats, ...others] : known;
  const inOrder = rest > 0 ? [...cats, ...many, ...countable.slice(0, places)] : whole;
  const hasNames = isBesideNames || known.length > 0;
  const shown = [
    ...inOrder.map(({ name }) => name),
    ...(rest > 0 ? [`${rest} more`] : []),
    ...assets.filter(isUnknown).map(({ name }) => (hasNames ? unknownBesideNames : name)),
  ];
  if (shown.length === 1) return shown[0];
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** The assets that share one reason, one address and how much of the coin goes there. */
interface NamedTogether extends Pick<AssetTarget, 'reason' | 'isCertain' | 'isOnlyForRunes'> {
  address: string | null;
  /** The outputs without an address that take them, each once. */
  scripts: string[];
  names: Named[];
  /** The verb and the words around it are for one thing. */
  isOne: boolean;
}

function addressOf({ output, reason }: AssetTarget): string | null {
  const isAnAddress = reason === 'foreign' || reason === 'own-account';
  return isAnAddress ? (output?.address ?? null) : null;
}

/** The scripts of the outputs that belong to somebody and have no address, each once. */
function scriptsOf(targets: AssetTarget[]): string[] {
  const scripts = targets.flatMap(({ output, reason }) =>
    reason === 'foreign' && output?.address === null ? [output.script] : []
  );
  return unique(scripts);
}

/** The assets of a coin by where they go, the heaviest reason first. */
function together(
  assets: AssetOnTheWay[],
  targetsOf: (asset: AssetOnTheWay) => AssetTarget[]
): NamedTogether[] {
  const groups = new Map<string, NamedTogether>();
  for (const asset of assets) {
    for (const target of targetsOf(asset)) {
      const { isCertain, isOnlyForRunes, reason } = target;
      const place = { reason, address: addressOf(target), isCertain, isOnlyForRunes };
      const key = JSON.stringify(place);
      const group = groups.get(key) ?? { ...place, scripts: [], names: [], isOne: true };
      group.scripts = unique([...group.scripts, ...scriptsOf([target])]);
      const { kind, name } = asset;
      if (!group.names.some(named => named.name === name)) group.names.push({ kind, name });
      group.isOne = group.names.length === 1 && !asset.isSeveral;
      groups.set(key, group);
    }
  }
  return [...groups.values()].sort(
    (a, b) => targetReasons.indexOf(a.reason) - targetReasons.indexOf(b.reason)
  );
}

function atStart(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/** The sentences about one reason, as the window says them. */
function lineOf(group: NamedTogether, price: string | null, nameScripts: NameScripts): TextPart[] {
  const { isCertain, isOne, names, reason, scripts } = group;
  const asset = listOf(names);
  const subject = `${atStart(asset)} ${isOne ? 'goes' : 'go'} to`;
  const partOfCoin = 'Part of this coin goes to';
  const onThatPart = `${atStart(asset)} may be on that part.`;
  const address = group.address === null ? nameScripts(scripts) : { address: group.address };
  const notOurs =
    scripts.length > 1
      ? 'which are not addresses of this wallet'
      : 'which is not an address of this wallet';
  if (group.isOnlyForRunes) {
    const runesGo = 'If runes are on this coin, they go to';
    if (reason === 'unspendable') return [`${runesGo} an output nobody can spend and are lost.`];
    const whose =
      reason === 'own-account' ? 'an address of another account of this wallet' : notOurs;
    return [`${runesGo} `, address, `, ${whose}.`];
  }
  switch (reason) {
    case 'fee':
      return isCertain
        ? [`${subject} the miner as fee and ${isOne ? 'is' : 'are'} lost.`]
        : [`${partOfCoin} the miner as fee. ${onThatPart}`];
    case 'unspendable':
      return isCertain
        ? [`${subject} an output nobody can spend, and ${isOne ? 'is' : 'are'} lost.`]
        : [`${partOfCoin} an output nobody can spend. ${onThatPart}`];
    case 'foreign':
      if (!isCertain) {
        return [`${partOfCoin} `, address, `, ${notOurs}. ${onThatPart}`];
      }
      return price === null
        ? [`${subject} `, address, `, ${notOurs}.`]
        : [`${subject} `, address, `. You get ${price}.`];
    case 'unchecked-coin':
      return [
        `Where ${asset} ${isOne ? 'goes' : 'go'} could not be checked, because another coin of this transaction could not be checked.`,
      ];
    case 'unchecked-runes':
      return [
        `This transaction has instructions for runes that this wallet does not read. Where ${asset} ${isOne ? 'goes' : 'go'} could not be checked.`,
      ];
    case 'can-change':
      return [
        `Others can change this transaction so that ${asset} ${isOne ? 'goes' : 'go'} to someone else.`,
      ];
    case 'own-account':
    default:
      return isCertain
        ? [`${subject} `, address, ', an address of another account of this wallet.']
        : [
            `${partOfCoin} `,
            address,
            `, an address of another account of this wallet. ${onThatPart}`,
          ];
  }
}

type Shorten = (address: string) => string;
/** The words for one address, or for the scripts without one, in a statement. */
type NameTaker = (places: AssetTarget[]) => string;

/** An address in a statement takes no tap. */
function takerNamer(shorten: Shorten, assets: AssetOnTheWay[]): NameTaker {
  const nameScripts = scriptNamer(assets);
  return places => {
    const address = addressOf(places[0]);
    return address === null ? nameScripts(scriptsOf(places)) : shorten(address);
  };
}

interface StatementArgs {
  formatAmount: FormatAmount;
  shorten: Shorten;
}

/** What the tick says about one asset. */
interface Ticked {
  /** Where the asset goes: one place for sure, or each one a part of its coin goes to. */
  places: AssetTarget[];
  /** The foreign place that gets the runes of the coin, if content nobody could name has any. */
  runesTo: AssetTarget | undefined;
  /** Whether nobody checked where the runes of the coin go, if it has any, besides these places. */
  isRunesUnchecked: boolean;
  /** Whether others can still send it elsewhere, besides these places. */
  isOpen: boolean;
}

/** Runes alone go somewhere else than the sats only where nobody could name the content. */
function tickedOf({ targets }: AssetOnTheWay): Ticked {
  const forRunes = targets.filter(({ isOnlyForRunes }) => isOnlyForRunes);
  const forAll = targets.filter(target => !forRunes.includes(target));
  const known = forAll.filter(({ reason }) => reason !== 'can-change');
  const told = [known, forRunes].find(({ length }) => length > 0) ?? targets;
  const [first] = told;
  const runes = told === forRunes ? undefined : forRunes.find(({ reason }) => reason === 'foreign');
  return {
    places: first.isCertain
      ? [first]
      : uniqueBy(
          told.filter(({ isCertain }) => !isCertain),
          takerOf
        ),
    runesTo: runes,
    isRunesUnchecked: isPlace(first) && forAll.some(({ reason }) => reason === 'unchecked-runes'),
    isOpen: told !== targets && forAll.length > known.length,
  };
}

/** Who gets it: the reason, and for an address of somebody else which one. */
function takerOf({ output, reason }: AssetTarget): string {
  return reason === 'foreign' ? `${reason} ${output?.address ?? output?.script}` : reason;
}

/** One key for each place that has words of its own: scripts without an address share theirs. */
function placeKey(target: AssetTarget): string {
  return JSON.stringify([target.reason, addressOf(target), target.isCertain]);
}

/**
 * The places after "may": "go to the miner as fee and be lost, or go to <address>". From four
 * addresses on it says how many, and the lines above the tick name each. Outputs without an
 * address are no part of that number and stand behind it as one place.
 */
function placesOf(places: AssetTarget[], nameTaker: NameTaker): string {
  const distinct = uniqueBy(places, placeKey);
  const foreign = distinct.filter(({ reason }) => reason === 'foreign');
  const withAddress = foreign.filter(place => addressOf(place) !== null);
  const isToScripts = withAddress.length < foreign.length;
  const comma = distinct.length > 1 ? '' : ',';
  const each = [
    ...distinct
      .filter(place => !foreign.includes(place))
      .map(({ reason }) =>
        reason === 'fee'
          ? 'go to the miner as fee and be lost'
          : `go to an output nobody can spend${comma} and be lost`
      ),
    ...(withAddress.length > maxNamedTakers
      ? [`go to ${withAddress.length} addresses that are not of this wallet`]
      : withAddress.map(place => `go to ${nameTaker([place])}`)),
    ...(isToScripts
      ? [`go to ${nameTaker(places.filter(place => scriptsOf([place]).length > 0))}`]
      : []),
  ];
  return each.length === 1 ? each[0] : `${each.slice(0, -1).join(', ')}, or ${each.at(-1)}`;
}

/** The assets of a coin whose places read alike, the heaviest reason first. */
interface TickedTogether {
  places: AssetTarget[];
  names: Named[];
  isOne: boolean;
}

/** What the person knows about these assets, as it stands after "I know that" or beside others. */
function knownOf(
  { isOne, names, places }: TickedTogether,
  nameTaker: NameTaker,
  isBesideNames = false
): string {
  const asset = listOf(names, isBesideNames);
  const [place] = places;
  const { isCertain, reason } = place;
  if (!isPlace(place)) return `I may lose ${asset}`;
  if (!isCertain) return `${asset} may ${placesOf(places, nameTaker)}`;
  const goes = `${asset} ${isOne ? 'goes' : 'go'} to`;
  const lost = `${isOne ? 'is' : 'are'} lost`;
  if (reason === 'fee') return `${goes} the miner as fee and ${lost}`;
  if (reason === 'unspendable') return `${goes} an output nobody can spend, and ${lost}`;
  return `${goes} ${nameTaker(places)}`;
}

/** Whether the reason says where the asset goes, and not only that it may be lost. */
function isPlace({ reason }: AssetTarget): boolean {
  return reason === 'fee' || reason === 'unspendable' || reason === 'foreign';
}

/** "I know that A.", "I know that A, and that B.", "I know that A, that B, and that C." */
function thatEach(start: string, parts: string[]): string {
  const each = parts.map(part => `that ${part}`);
  if (each.length === 1) return `${start} ${each[0]}.`;
  return `${start} ${each.slice(0, -1).join(', ')}, and ${each.at(-1)}.`;
}

/** What stands behind the parts of a tick, each once. */
function endingsOf(ticked: Ticked[], nameTaker: NameTaker): string[] {
  const endings = new Set<string>();
  const named = ticked.flatMap(asset => asset.places.map(takerOf));
  for (const { runesTo } of ticked) {
    if (runesTo && !named.includes(takerOf(runesTo))) {
      const taker = nameTaker([runesTo]);
      endings.add(`runes on this coin, if there are any, go to ${taker}`);
    }
  }
  if (ticked.some(({ isRunesUnchecked }) => isRunesUnchecked)) {
    endings.add('where runes on this coin go, if there are any, could not be checked');
  }
  if (ticked.some(({ isOpen }) => isOpen)) {
    endings.add('others can still change this transaction');
  }
  return [...endings];
}

/**
 * What the person ticks: every asset of the coin with every place it may go to, those that
 * share their places in one part. Many rare sats of a coin that is split are told as what the
 * coin carries, because any of them may go to each place. Content nobody could name comes last
 * where it has a part of its own, since "else" needs the names before it. Behind it stand an
 * address that only unread runes would go to and no part names yet, that nobody checked where
 * unread runes go, and that others can still change where all this goes.
 */
function statementOf(
  { assets, exchange, isWholeCoin, price, value }: AssetsAtRisk,
  { formatAmount, shorten }: StatementArgs
): string {
  const groups = new Map<string, TickedTogether>();
  const nameTaker = takerNamer(shorten, assets);
  const ticked = assets.map(asset => ({ asset, ...tickedOf(asset) }));
  for (const { asset, places } of ticked) {
    const { isSeveral, kind, name } = asset;
    const isSpread = kind === 'many-rare-sats' && !places[0].isCertain;
    const key = JSON.stringify([isSpread, unique(places.map(placeKey))]);
    const group = groups.get(key) ?? { places: [], names: [], isOne: true };
    group.places = uniqueBy([...group.places, ...places], takerOf);
    if (!group.names.some(named => named.name === name)) group.names.push({ kind, name });
    group.isOne = group.names.length === 1 && !isSeveral;
    groups.set(key, group);
  }
  const [{ isOne, names, places }] = groups.values();
  if (groups.size === 1 && (exchange || (places[0].reason === 'foreign' && isWholeCoin))) {
    const sits = isOne ? 'it sits' : 'they sit';
    const given = `I give away ${listOf(names)} and the ${formatAmount(value)} ${sits} on`;
    const taker = exchange ? '' : ` to ${nameTaker(places)}`;
    const endings = endingsOf(ticked, nameTaker);
    const paid = exchange ? exchange.amount : price;
    const isPaid = paid === null ? '' : ` for ${formatAmount(paid)}`;
    const andKnown = endings.length > 0 ? thatEach(', and I know', endings) : '.';
    return `${given}${taker}${isPaid}${andKnown}`;
  }
  const isBesideNames = assets.some(asset => !isUnknown(asset));
  const parts = [...groups.values()]
    .sort((x, y) => weightOf(x) - weightOf(y))
    .flatMap(group => {
      const [{ kind, name }] = group.names;
      const isSpread = kind === 'many-rare-sats' && !group.places[0].isCertain;
      return isSpread
        ? [`this coin carries ${name}`, `any of them may ${placesOf(group.places, nameTaker)}`]
        : [knownOf(group, nameTaker, isBesideNames)];
    });
  const isKnown = groups.size > 1 || isPlace(places[0]);
  return thatEach(isKnown ? 'I know' : 'I understand', [...parts, ...endingsOf(ticked, nameTaker)]);
}

/** The order of the parts: the heaviest reason, many rare sats, content nobody could name. */
function weightOf({ names, places }: TickedTogether): number {
  const reason = targetReasons.indexOf(places[0].reason);
  if (names.every(isUnknown)) return 2 * targetReasons.length + reason;
  const isSpread = names[0].kind === 'many-rare-sats' && !places[0].isCertain;
  return (isSpread ? targetReasons.length : 0) + reason;
}

/** What the window says about the assets of a coin, one line per reason, and the statement to tick. */
export function assetsText(
  risk: AssetsAtRisk,
  args: StatementArgs
): { lines: TextPart[][]; statement: string } {
  const { assets, exchange, price } = risk;
  const { formatAmount } = args;
  const statement = statementOf(risk, args);
  if (exchange) {
    const asset = listOf(uniqueBy(assets, ({ name }) => name));
    const paid = formatAmount(exchange.amount);
    const line = [
      `Whoever completes this transaction gets ${asset}. You get ${paid} at `,
      { address: exchange.address },
      '.',
    ];
    return { lines: [line], statement };
  }
  const nameScripts = scriptNamer(assets);
  const groups = together(assets, ({ targets }) => targets);
  const paid = price === null ? null : formatAmount(price);
  return { lines: groups.map(group => lineOf(group, paid, nameScripts)), statement };
}

/** What the window says about assets that need no tick. */
export function infoText({ assets }: AssetsInfo): TextPart[][] {
  const nameScripts = scriptNamer(assets);
  return together(assets, ({ targets }) => targets).map(group => lineOf(group, null, nameScripts));
}
