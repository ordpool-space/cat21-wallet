import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import {
  type CoinAssetKind,
  type UtxoAssetDetail,
  coinAssetLines,
  rareSatGroupInSentence,
} from 'ordpool-sdk/core';
import { uniqueBy } from 'remeda';

import type { SignedInputContent } from '@app/features/plain-send-coins/plain-send-coins.types';

import {
  type AssetsAtRisk,
  type AssetsInfo,
  type NamedKind,
  assetsOnTheWay,
  unknownAsset,
} from './assets-on-the-way';
import type { PsbtSigningPlan, WalletAddresses } from './psbt-signing.types';
import { type PlacedAsset, isTransactionFixed } from './signature-scope';
import type { RequestOutput, UnsignedCoin } from './signed-amounts';

const whatCanChangeCopy = {
  coinsAdded:
    'Others can still add coins to this transaction after you sign it. The outputs stay as shown.',
  changeable: 'Others can still change this transaction after you sign it.',
  onlyOutput: (amount: string, address: string) =>
    `Only this output is protected: ${amount} to ${address}.`,
  outputPerCard: 'Each signature protects only the output on its own card.',
  outputOnSomeCards:
    'A coin whose card names a protected output can be spent as soon as that one output is paid. What you sign now for your other coins only counts if every output stays as shown.',
};

/** What others can change once the wallet signed. */
export type OpenAfterSigning =
  /** Every signature fixes every output, and one of them lets others add coins. */
  | { kind: 'coins-added' }
  /** The only signature protects this one output. */
  | { kind: 'one-output'; output: RequestOutput }
  /** Several signatures, each with a protected output on its card. */
  | { kind: 'output-per-card' }
  /** Some signatures protect one output, the others all of them. */
  | { kind: 'output-on-some-cards' };

/** The assets of a coin that leave this account or may leave it, with its box. */
interface AssetsToConfirm extends AssetsAtRisk {
  /**
   * Names this very statement for this very request: another content, place, address or amount
   * has another one, so a tick is for what stood beside it.
   */
  token: string;
}

export interface WhatCanChange {
  /** `null` when the signatures fix the whole transaction. */
  open: OpenAfterSigning | null;
  /** What leaves this account or may leave it: one box per coin. */
  assets: AssetsToConfirm[];
  /** What is said without a box: another account of ours gets it, or nothing is signed for it. */
  info: AssetsInfo[];
}

interface WhatCanChangeArgs {
  /** The request as it was sent, so that a tick is for this one only. */
  psbtHex: string;
  plan: PsbtSigningPlan;
  outputs: (RequestOutput & { script: string })[];
  /** The coins of ours the request spends and does not ask to sign (`signedAmounts`). */
  unsigned: Pick<UnsignedCoin, 'position' | 'spentBy' | 'signedFor'>[];
  /** For each input whether script and value of its coin are proven. */
  proven: readonly boolean[];
  wallet: Pick<WalletAddresses, 'own' | 'home'>;
  contentOf(outpoint: string): SignedInputContent;
}

type FormatAmount = (amount: bigint) => string;

/** The words of the dialog for what others can change. */
export function openText(open: OpenAfterSigning, formatAmount: FormatAmount): string {
  const { changeable, coinsAdded, onlyOutput, outputOnSomeCards, outputPerCard } =
    whatCanChangeCopy;
  switch (open.kind) {
    case 'coins-added':
      return coinsAdded;
    case 'one-output': {
      const { amount, address } = open.output;
      return `${changeable} ${onlyOutput(formatAmount(amount), address ?? 'a script without an address')}`;
    }
    case 'output-per-card':
      return `${changeable} ${outputPerCard}`;
    case 'output-on-some-cards':
    default:
      return `${changeable} ${outputOnSomeCards}`;
  }
}

/** Where an asset sits: of a rare sat the scan says it, of the others that are on a sat it does not. */
function placeOf(kind: CoinAssetKind | undefined, rareSatOffset: number | undefined): PlacedAsset {
  if (kind === undefined) return { kind: 'unknown' };
  if (kind === 'rune') return { kind };
  const isPlaced = kind === 'rare-sat' && rareSatOffset !== undefined;
  return { kind: 'sat', offset: isPlaced ? BigInt(rareSatOffset) : null };
}

interface NamedAsset {
  /** The line of the asset, as the window lists what a coin carries. */
  name: string;
  /** The asset as a sentence names it; the same for every line about one sat. */
  inSentence: string;
  /** Whether `inSentence` names more than one thing. */
  isSeveral: boolean;
  namedKind: NamedKind;
  /** The asset by its own name where `inSentence` is a count of several, or `null`. */
  behindCount: string | null;
  /** What `name` shortens, or `null` when it is complete. */
  fullName: string | null;
  asset: PlacedAsset;
}

const unknownContent: NamedAsset = {
  name: unknownAsset,
  inSentence: unknownAsset,
  isSeveral: false,
  namedKind: 'unknown',
  behindCount: null,
  fullName: null,
  asset: { kind: 'unknown' },
};

/** More rare sats than the scan lists, in the words of their line. They sit all over the coin. */
function manyRareSats(line: string): NamedAsset {
  const name = `${line.charAt(0).toLowerCase()}${line.slice(1)}`;
  return {
    ...{ name, inSentence: name, isSeveral: true, fullName: null },
    ...{ namedKind: 'many-rare-sats', behindCount: null },
    asset: { kind: 'sat', offset: null },
  };
}

/** The rare sats of a coin in the order of their lines, each entry one kind of one sat. */
function rareSatsOf({ rareSat, rareSats }: UtxoAssetDetail) {
  if (rareSats.length > 0 || !rareSat) return rareSats;
  return [{ sat: rareSat.sat, block: rareSat.block, kind: rareSat.rarity, offset: undefined }];
}

/** The ids of the cats of a coin whose number is not known. They share one line, which names none of them. */
export function unnumberedCatIds({ catIds, cats }: UtxoAssetDetail): string[] {
  if (cats.length === 0) return catIds;
  return cats.flatMap(({ catId, number }) => (number === null ? [catId] : []));
}

/** How a sentence names these cats. */
function unnumberedCats(count: number): string {
  return count === 1
    ? 'a cat whose number is not known'
    : `${count} cats whose numbers are not known`;
}

/**
 * Each named asset with its place, those behind a counted line one by one. The lines of
 * the rare sats stand in the order of `rareSats`: one for each entry, behind a count one for
 * each sat. More rare sats than the scan lists are one entry: the coin was read, so
 * they are no unknown content, and the ones it lists are not all of them. Cats
 * behind a count are placed one by one, and the sentences name them by the count,
 * with or without a number.
 */
function placedAssets(assets: UtxoAssetDetail): NamedAsset[] {
  const shown = coinAssetLines(assets);
  const lines = shown.flatMap(line => {
    const isMany = assets.moreRareSats && line.parts?.kind === 'rare-sat';
    return isMany ? [line] : (line.items ?? [line]);
  });
  const rareSats = rareSatsOf(assets);
  const catCount = shown.find(({ items, parts }) => items && parts?.kind === 'cat')?.text;
  const isCounted = shown.some(({ items, parts }) => items && parts?.kind === 'rare-sat');
  const rareSatLines = isCounted ? uniqueBy(rareSats, ({ sat }) => sat) : rareSats;
  const numbered = assets.cats.filter(({ number }) => number !== null).length;
  const unnumbered = unnumberedCatIds(assets).length;
  const firstRareSat = lines.findIndex(({ parts }) => parts?.kind === 'rare-sat');
  const firstCat = lines.findIndex(({ parts }) => parts?.kind === 'cat');
  const named = lines.map(({ parts, text, title }, index): NamedAsset => {
    const kind = parts?.kind;
    if (kind === 'rare-sat' && assets.moreRareSats) return manyRareSats(text);
    if (kind === 'cat' && catCount !== undefined) {
      return {
        ...{ name: text, fullName: title, asset: placeOf(kind, undefined) },
        ...{ inSentence: catCount, isSeveral: true, namedKind: 'many-cats' },
        // The title of a cat without a number says its whole id.
        behindCount: title ?? text,
      };
    }
    const rareSat = kind === 'rare-sat' ? rareSatLines[index - firstRareSat] : undefined;
    // The cats without a number stand behind the numbered ones, and one phrase names them all.
    const isUnnumbered = kind === 'cat' && index >= firstCat + numbered;
    function inSentence() {
      if (rareSat) return rareSatGroupInSentence(rareSats.filter(({ sat }) => sat === rareSat.sat));
      return isUnnumbered ? unnumberedCats(unnumbered) : text;
    }
    return {
      name: text,
      inSentence: inSentence(),
      isSeveral: isUnnumbered && unnumbered > 1,
      namedKind: kind === 'cat' ? 'cat' : 'other',
      behindCount: null,
      fullName: title,
      asset: placeOf(kind, rareSat?.offset),
    };
  });
  const isComplete = named.length > 0 && !assets.incomplete;
  return isComplete ? named : [...named, unknownContent];
}

function placedContent(content: SignedInputContent): NamedAsset[] {
  // Confirm stays off until every coin is checked, so there is nothing to ask before that.
  if (content.state === 'plain' || content.state === 'checking') return [];
  if (content.state === 'assets') return placedAssets(content.assets);
  return [unknownContent];
}

/** What a coin carries: every asset that could be named, and whether that is all. */
export interface CoinContents {
  assets: NamedAsset[];
  isComplete: boolean;
}

/** What the dialog says a coin carries; nothing for plain bitcoin and while it is checked. */
export function assetsCarried(content: SignedInputContent): CoinContents {
  const placed = placedContent(content);
  return {
    assets: placed.filter(asset => asset !== unknownContent),
    isComplete: !placed.includes(unknownContent),
  };
}

/**
 * Where the assets of a request go, and what others can still change once the
 * wallet signed, from the inputs the wallet signs and the types it signs them
 * with. A request whose signatures fix everything leaves nothing open.
 */
export function whatCanChange({
  psbtHex,
  plan,
  outputs,
  unsigned,
  proven,
  wallet,
  contentOf,
}: WhatCanChangeArgs): WhatCanChange {
  const { coins, targets } = plan;

  function openAfterSigning(): OpenAfterSigning | null {
    const single = targets.filter(({ scope }) => scope.outputs !== 'every');
    if (single.length === 0) {
      return targets.every(isTransactionFixed) ? null : { kind: 'coins-added' };
    }
    if (single.length < targets.length) return { kind: 'output-on-some-cards' };
    if (single.length > 1) return { kind: 'output-per-card' };
    const { address, amount } = outputs[single[0].position];
    return { kind: 'one-output', output: { address, amount } };
  }
  function coinAt(position: number) {
    const { outpoint } = coins[position];
    return { position, outpoint, carries: assetsCarried(contentOf(outpoint)) };
  }

  const { assets, info } = assetsOnTheWay({
    tx: {
      inputValues: coins.map(({ amount }) => amount),
      outputs: outputs.map(({ address, amount, script }) => ({ address, script, value: amount })),
    },
    coins: [
      ...targets.map(({ position, scope, spentBy }) => ({
        ...coinAt(position),
        scope,
        signedFor: null,
        isOurs: spentBy === 'our-key',
      })),
      ...unsigned.map(({ position, signedFor, spentBy }) => ({
        ...coinAt(position),
        scope: null,
        signedFor,
        isOurs: spentBy === 'our-key',
      })),
    ],
    proven,
    wallet,
  });
  const typeAt = new Map(targets.map(({ position, sighashType }) => [position, sighashType]));
  return {
    open: openAfterSigning(),
    assets: assets.map(risk => ({
      ...risk,
      token: bytesToHex(
        sha256(
          utf8ToBytes(
            JSON.stringify(
              ['assets', psbtHex, typeAt.get(risk.position), risk],
              (_, value: unknown) => (typeof value === 'bigint' ? value.toString() : value)
            )
          )
        )
      ),
    })),
    info,
  };
}
