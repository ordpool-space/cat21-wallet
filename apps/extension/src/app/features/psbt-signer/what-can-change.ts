import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { type CoinAssetKind, type UtxoAssetDetail, coinAssetLines } from 'ordpool-sdk/core';

import type { SignedInputContent } from '@app/features/plain-send-coins/plain-send-coins.types';

import type { CoinAtInput, PsbtSigningPlan, SigningTarget } from './psbt-signing.types';
import { type PlacedAsset, isLandingCertain, isTransactionFixed } from './signature-scope';
import type { RequestOutput } from './signed-amounts';

/** What stands for everything on a coin that could not be named. */
export const unknownAsset = 'whatever is on this coin';
const maxNamedAssets = 3;

const whatCanChangeCopy = {
  coinsAdded:
    'Others can still add coins to this transaction after you sign it. The outputs stay as shown.',
  changeable: 'Others can still change this transaction after you sign it.',
  onlyOutput: (amount: string, address: string) =>
    `Only this output is protected: ${amount} to ${address}.`,
  outputPerCard: 'Each signature protects only the output on its own card.',
  outputOnSomeCards:
    'A coin whose card names a protected output can be spent as soon as that one output is paid. What you sign now for your other coins only counts if every output stays as shown.',
  exchanged: (asset: string, amount: string, address: string) =>
    `Whoever completes this transaction gets ${asset}. You get ${amount} at ${address}.`,
  exchangedConsent: (asset: string, value: string, amount: string) =>
    `I give away ${asset} and the ${value} it sits on for ${amount}.`,
  mayBeLost: (asset: string) =>
    `Others can change this transaction so that ${asset} goes to someone else.`,
  mayBeLostConsent: (asset: string) => `I understand that I may lose ${asset}.`,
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

/** The assets of a coin whose way is open after signing: one box to tick. */
export interface AssetsAtRisk extends CoinAtInput {
  names: string[];
  /** What the coin holds and what the protected output pays us for it, or `null` without such a one. */
  exchange: { value: bigint; paid: RequestOutput } | null;
  /** Names this very statement for this very request; another content or request has another one. */
  token: string;
}

export interface WhatCanChange {
  /** `null` when the signatures fix the whole transaction. */
  open: OpenAfterSigning | null;
  assets: AssetsAtRisk[];
}

interface WhatCanChangeArgs {
  /** The request as it was sent, so that a tick is for this one only. */
  psbtHex: string;
  plan: PsbtSigningPlan;
  outputs: RequestOutput[];
  ownAddresses: readonly string[];
  contentOf(outpoint: string): SignedInputContent;
}

/** "A", "A and B", "A, B and C", "A, B, C and 4 more". */
function listOf(names: string[]): string {
  const rest = names.length - maxNamedAssets;
  const shown = rest > 0 ? [...names.slice(0, maxNamedAssets), `${rest} more`] : names;
  if (shown.length === 1) return shown[0];
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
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

/** What the dialog says about the assets of a coin, and the statement the person ticks. */
export function assetsText({ names, exchange }: AssetsAtRisk, formatAmount: FormatAmount) {
  const asset = listOf(names);
  if (exchange === null) {
    return {
      text: whatCanChangeCopy.mayBeLost(asset),
      statement: whatCanChangeCopy.mayBeLostConsent(asset),
    };
  }
  const paid = formatAmount(exchange.paid.amount);
  return {
    text: whatCanChangeCopy.exchanged(asset, paid, exchange.paid.address ?? ''),
    statement: whatCanChangeCopy.exchangedConsent(asset, formatAmount(exchange.value), paid),
  };
}

function placeOf(kind: CoinAssetKind | undefined): PlacedAsset {
  if (kind === undefined) return { kind: 'unknown' };
  return kind === 'rune' ? { kind } : { kind: 'sat', offset: null };
}

interface NamedAsset {
  name: string;
  /** What `name` shortens, or `null` when it is complete. */
  fullName: string | null;
  asset: PlacedAsset;
}

const unknownContent: NamedAsset = {
  name: unknownAsset,
  fullName: null,
  asset: { kind: 'unknown' },
};

/** Each named asset with its place; the scan does not say on which sat most of them sit. */
function placedAssets(assets: UtxoAssetDetail): NamedAsset[] {
  const named = coinAssetLines(assets).map(({ parts, text, title }) => ({
    name: text,
    fullName: title,
    asset: placeOf(parts?.kind),
  }));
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
 * What others can still change once the wallet signed, from the inputs the
 * wallet signs and the types it signs them with. A request whose signatures fix
 * everything leaves nothing open; an asset is named only when its way is.
 */
export function whatCanChange({
  psbtHex,
  plan,
  outputs,
  ownAddresses,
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
    return { kind: 'one-output', output: outputs[single[0].position] };
  }

  function assetsOf(target: SigningTarget): AssetsAtRisk[] {
    const { position, outpoint, amount, scope, sighashType } = target;
    const names = placedContent(contentOf(outpoint))
      .filter(
        ({ asset }) =>
          !isLandingCertain({
            signed: target,
            asset,
            inputAmounts: coins.map(coin => coin.amount),
            outputAmounts: outputs.map(output => output.amount),
          })
      )
      .map(({ name }) => name);
    if (names.length === 0) return [];
    const ownOutput = scope.outputs === 'own-position' ? outputs[position] : undefined;
    const isPaidToUs = !!ownOutput?.address && ownAddresses.includes(ownOutput.address);
    return [
      {
        position,
        outpoint,
        names,
        exchange: isPaidToUs ? { value: amount, paid: ownOutput } : null,
        token: bytesToHex(
          sha256(utf8ToBytes(JSON.stringify([psbtHex, position, sighashType, names])))
        ),
      },
    ];
  }

  return { open: openAfterSigning(), assets: targets.flatMap(assetsOf) };
}
