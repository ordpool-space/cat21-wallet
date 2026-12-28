import { uniqueBy } from 'remeda';

import { type AssetTarget, targetReasons } from './asset-destination';
import type { AssetOnTheWay, AssetsAtRisk, AssetsInfo, NamedKind } from './assets-on-the-way';

/** A piece of a sentence; an address stands apart, because it is shown shortened and opens on a tap. */
export type TextPart = string | { address: string };
type FormatAmount = (amount: bigint) => string;

const maxNamedAssets = 3;
const noAddress = 'a script without an address';
const unknownBesideNames = 'whatever else is on this coin';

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
 * entry for many rare sats. "12 cats" take one place and always come first. Content nobody could name always stands at the end, with "else"
 * beside a name, also one in another part of the sentence (`isBesideNames`).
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
  names: Named[];
  /** The verb and the words around it are for one thing. */
  isOne: boolean;
}

function addressOf({ output, reason }: AssetTarget): string | null {
  const isAnAddress = reason === 'foreign' || reason === 'own-account';
  return isAnAddress ? (output?.address ?? null) : null;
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
      const group = groups.get(key) ?? { ...place, names: [], isOne: true };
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
function lineOf(group: NamedTogether, price: string | null): TextPart[] {
  const { isCertain, isOne, names, reason } = group;
  const asset = listOf(names);
  const subject = `${atStart(asset)} ${isOne ? 'goes' : 'go'} to`;
  const partOfCoin = 'Part of this coin goes to';
  const onThatPart = `${atStart(asset)} may be on that part.`;
  const address = group.address === null ? noAddress : { address: group.address };
  if (group.isOnlyForRunes) {
    const runesGo = 'If runes are on this coin, they go to';
    if (reason === 'unspendable') return [`${runesGo} an output nobody can spend and are lost.`];
    const whose =
      reason === 'own-account'
        ? 'an address of another account of this wallet'
        : 'which is not an address of this wallet';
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
        return [
          `${partOfCoin} `,
          address,
          `, which is not an address of this wallet. ${onThatPart}`,
        ];
      }
      return price === null
        ? [`${subject} `, address, ', which is not an address of this wallet.']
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

/** The address in a statement, which takes no tap. */
function placeIn(address: string | null, shorten: Shorten): string {
  return address === null ? noAddress : shorten(address);
}

/** What the person knows about one reason, as it stands after "I know that" or beside others. */
function knownOf(
  { address, isCertain, isOne, names, reason }: NamedTogether,
  shorten: Shorten,
  isBesideNames = false
): string {
  const asset = listOf(names, isBesideNames);
  const goes = isCertain ? `${asset} ${isOne ? 'goes' : 'go'} to` : `${asset} may go to`;
  const lost = isCertain ? `${isOne ? 'is' : 'are'} lost` : 'be lost';
  if (reason === 'fee') return `${goes} the miner as fee and ${lost}`;
  if (reason === 'unspendable') return `${goes} an output nobody can spend, and ${lost}`;
  if (reason === 'foreign') return `${goes} ${placeIn(address, shorten)}`;
  return `I may lose ${asset}`;
}

type Shorten = (address: string) => string;
interface StatementArgs {
  formatAmount: FormatAmount;
  shorten: Shorten;
}

/** Many rare sats of a coin that is split: they go to several places at once. */
function isSpread({ kind, targets }: AssetOnTheWay): boolean {
  return kind === 'many-rare-sats' && !targets[0].isCertain;
}

/**
 * The places a part of the coin goes to, for one thing after "may": "go to the miner as fee
 * and be lost, or go to <address>". That others can change the transaction is no such place,
 * and only the lines say it.
 */
function placesOf(targets: AssetTarget[], shorten: Shorten): string {
  const places = targets
    .filter(({ isCertain }) => !isCertain)
    .map(target => {
      if (target.reason === 'fee') return 'go to the miner as fee and be lost';
      if (target.reason === 'unspendable') return 'go to an output nobody can spend and be lost';
      return `go to ${placeIn(addressOf(target), shorten)}`;
    });
  const each = [...new Set(places)];
  return each.length === 1 ? each[0] : `${each.slice(0, -1).join(', ')}, or ${each.at(-1)}`;
}

/**
 * What the person ticks: every asset of the coin, with its heaviest reason. Many rare sats of
 * a coin that is split are told as what the coin carries, with every place they may go to.
 * Content nobody could name comes last where it has a part of its own, since "else" needs
 * the names before it.
 */
function statementOf(
  { assets, exchange, isWholeCoin, price, value }: AssetsAtRisk,
  { formatAmount, shorten }: StatementArgs
): string {
  const spread = assets.filter(isSpread);
  const groups = together(
    assets.filter(asset => !isSpread(asset)),
    ({ targets }) => targets.slice(0, 1)
  );
  if (groups.length > 1 || spread.length > 0) {
    const named = groups.filter(({ names }) => !names.every(isUnknown));
    const unnamed = groups.filter(({ names }) => names.every(isUnknown));
    const isBesideNames = named.length > 0 || spread.length > 0;
    const parts = [
      ...named.map(group => knownOf(group, shorten)),
      ...spread.flatMap(({ name, targets }) => [
        `this coin carries ${name}`,
        `any of them may ${placesOf(targets, shorten)}`,
      ]),
      ...unnamed.map(group => knownOf(group, shorten, isBesideNames)),
    ].map(part => `that ${part}`);
    return `I know ${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}.`;
  }
  const [{ address, isOne, names, reason }] = groups;
  const sits = isOne ? 'it sits' : 'they sit';
  const given = `I give away ${listOf(names)} and the ${formatAmount(value)} ${sits} on`;
  if (exchange) return `${given} for ${formatAmount(exchange.amount)}.`;
  if (reason === 'foreign' && isWholeCoin) {
    const isPaid = price === null ? '' : ` for ${formatAmount(price)}`;
    return `${given} to ${placeIn(address, shorten)}${isPaid}.`;
  }
  const isKnown = reason === 'fee' || reason === 'unspendable' || reason === 'foreign';
  return isKnown
    ? `I know that ${knownOf(groups[0], shorten)}.`
    : `I understand that ${knownOf(groups[0], shorten)}.`;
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
  const groups = together(assets, ({ targets }) => targets);
  const paid = price === null ? null : formatAmount(price);
  return { lines: groups.map(group => lineOf(group, paid)), statement };
}

/** What the window says about assets that need no tick. */
export function infoText({ assets }: AssetsInfo): TextPart[][] {
  return together(assets, ({ targets }) => targets).map(group => lineOf(group, null));
}
