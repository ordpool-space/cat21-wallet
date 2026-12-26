import { type AssetTarget, targetReasons } from './asset-destination';
import type { AssetOnTheWay, AssetsAtRisk, AssetsInfo } from './assets-on-the-way';

/** A piece of a sentence; an address stands apart, because it is shown shortened and opens on a tap. */
export type TextPart = string | { address: string };
type FormatAmount = (amount: bigint) => string;

const maxNamedAssets = 3;
const noAddress = 'a script without an address';

/** "A", "A and B", "A, B and C", "A, B, C and 4 more". */
function listOf(names: string[]): string {
  const rest = names.length - maxNamedAssets;
  const shown = rest > 0 ? [...names.slice(0, maxNamedAssets), `${rest} more`] : names;
  if (shown.length === 1) return shown[0];
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** The assets that share one reason, one address and how much of the coin goes there. */
interface NamedTogether extends Pick<AssetTarget, 'reason' | 'isCertain' | 'isOnlyForRunes'> {
  address: string | null;
  names: string[];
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
      if (!group.names.includes(asset.name)) group.names.push(asset.name);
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
  shorten: Shorten
): string {
  const asset = listOf(names);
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

/** What the person ticks: every asset of the coin once, with its heaviest reason. */
function statementOf(
  { assets, exchange, isWholeCoin, price, value }: AssetsAtRisk,
  { formatAmount, shorten }: StatementArgs
): string {
  const groups = together(assets, ({ targets }) => targets.slice(0, 1));
  const [{ address, isOne, names, reason }] = groups;
  if (groups.length > 1) {
    const known = groups.map(group => `that ${knownOf(group, shorten)}`);
    return `I know ${known.slice(0, -1).join(', ')}, and ${known[known.length - 1]}.`;
  }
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
    const asset = listOf([...new Set(assets.map(({ name }) => name))]);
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
