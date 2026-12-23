import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { type CoinAssetKind, type UtxoAssetDetail, coinAssetLines } from 'ordpool-sdk/core';

import type { SignedInputContent } from '@app/features/plain-send-coins/plain-send-coins.types';

import type { CoinAtInput, PsbtSigningPlan, SigningTarget } from './psbt-signing.types';
import { type PlacedAsset, isLandingCertain, isTransactionFixed } from './signature-scope';
import type { RequestOutput } from './signed-amounts';

const unknownAsset = 'whatever is on this coin';
const maxNamedAssets = 3;

export const whatCanChangeCopy = {
  coinsAdded:
    'Others can still add coins to this transaction after you sign it. The outputs stay as shown.',
  changeable: 'Others can still change this transaction after you sign it.',
  onlyOutput: (amount: string, address: string) =>
    `Only this output is protected: ${amount} to ${address}.`,
  outputPerCard: 'Each signature protects only the output on its own card.',
  exchanged: (asset: string, amount: string, address: string) =>
    `Whoever completes this transaction gets ${asset}. You get ${amount} at ${address}.`,
  exchangedConsent: (asset: string, value: string, amount: string) =>
    `I give away ${asset} and the ${value} it sits on for ${amount}.`,
  mayBeLost: (asset: string) =>
    `Others can change this transaction so that ${asset} goes to someone else.`,
  placeUnknown: (asset: string) =>
    `The amount of a coin before yours is not known, so ${asset} may go to someone else.`,
  mayBeLostConsent: (asset: string) => `I understand that I may lose ${asset}.`,
};

/** An asset whose way is open after signing: what the dialog says, and what the person ticks. */
interface AssetAtRisk {
  text: string;
  /** The coin the statement is about. */
  coin: CoinAtInput;
  /** Names this very statement for this very request; another content or request has another one. */
  token: string;
  /** The label of the checkbox. */
  statements: string[];
}

export interface WhatCanChange {
  /** What others can change, or `null` when the signatures fix the whole transaction. */
  text: string | null;
  assets: AssetAtRisk[];
}

interface WhatCanChangeArgs {
  /** The request as it was sent, so that a tick is for this one only. */
  psbtHex: string;
  plan: PsbtSigningPlan;
  outputs: RequestOutput[];
  ownAddresses: readonly string[];
  contentOf(outpoint: string): SignedInputContent;
  /** Whether the amount of this input is known from the network or from its parent transaction. */
  isAmountKnown(position: number): boolean;
  formatAmount(amount: bigint): string;
}

/** "A", "A and B", "A, B and C", "A, B, C and 4 more". */
function listOf(names: string[]): string {
  const rest = names.length - maxNamedAssets;
  const shown = rest > 0 ? [...names.slice(0, maxNamedAssets), `${rest} more`] : names;
  if (shown.length === 1) return shown[0];
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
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
  assets: Pick<NamedAsset, 'name' | 'fullName'>[];
  isComplete: boolean;
}

/** What the dialog says a coin carries; nothing for plain bitcoin and while it is checked. */
export function assetsCarried(content: SignedInputContent): CoinContents {
  const placed = placedContent(content);
  return {
    assets: placed.flatMap(({ asset, name, fullName }) =>
      asset.kind === 'unknown' && name === unknownAsset ? [] : [{ name, fullName }]
    ),
    isComplete: !placed.includes(unknownContent),
  };
}

/**
 * What others can still change once the wallet signed, in the words of the
 * dialog, from the inputs the wallet signs and the types it signs them with. A
 * request whose signatures fix everything has no such text; an asset is named
 * there only when its place among the sats is not known.
 */
export function whatCanChange({
  psbtHex,
  plan,
  outputs,
  ownAddresses,
  contentOf,
  isAmountKnown,
  formatAmount,
}: WhatCanChangeArgs): WhatCanChange {
  const { coins, targets } = plan;

  function text(): string | null {
    const single = targets.filter(({ scope }) => scope.outputs !== 'every');
    if (single.length > 1) {
      return `${whatCanChangeCopy.changeable} ${whatCanChangeCopy.outputPerCard}`;
    }
    if (single.length === 1) {
      const { amount, address } = outputs[single[0].position];
      const only = whatCanChangeCopy.onlyOutput(
        formatAmount(amount),
        address ?? 'a script without an address'
      );
      return `${whatCanChangeCopy.changeable} ${only}`;
    }
    return targets.every(isTransactionFixed) ? null : whatCanChangeCopy.coinsAdded;
  }

  function assetsOf(target: SigningTarget): AssetAtRisk[] {
    const { position, outpoint, amount, scope, sighashType } = target;
    const names = placedContent(contentOf(outpoint))
      .filter(
        ({ asset }) =>
          !isLandingCertain({
            signed: target,
            asset,
            inputAmounts: coins.map((coin, at) => ({
              amount: coin.amount,
              isKnown: isAmountKnown(at),
            })),
            outputAmounts: outputs.map(output => output.amount),
          })
      )
      .map(({ name }) => name);
    if (names.length === 0) return [];
    const asset = listOf(names);
    const ownOutput = scope.outputs === 'own-position' ? outputs[position] : undefined;
    const coin = { position, outpoint };
    const token = bytesToHex(
      sha256(utf8ToBytes(JSON.stringify([psbtHex, position, sighashType, names])))
    );
    if (ownOutput?.address && ownAddresses.includes(ownOutput.address)) {
      const paid = formatAmount(ownOutput.amount);
      return [
        {
          coin,
          token,
          text: whatCanChangeCopy.exchanged(asset, paid, ownOutput.address),
          statements: [whatCanChangeCopy.exchangedConsent(asset, formatAmount(amount), paid)],
        },
      ];
    }
    const says = isTransactionFixed(target)
      ? whatCanChangeCopy.placeUnknown
      : whatCanChangeCopy.mayBeLost;
    return [
      { coin, token, text: says(asset), statements: [whatCanChangeCopy.mayBeLostConsent(asset)] },
    ];
  }

  return { text: text(), assets: targets.flatMap(assetsOf) };
}
