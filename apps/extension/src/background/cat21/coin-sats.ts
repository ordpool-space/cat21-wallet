import { type CoreFundingUtxo, classifyFundingCoin } from 'ordpool-sdk/core';

import type { HeldAs } from '@shared/cat21/spent-outpoints';

import type { TouchedCoins } from './spent-coins';

/** What the coins an action chooses from are worth. Each coin counts in exactly one amount. */
export interface CoinSats {
  /** On coins an action pays with. */
  spendableSats: number;
  /** On coins with a cat, an inscription, a rune or a rare sat, also when one is in use. */
  protectedSats: number;
  /** On coins whose content could not be read. */
  uncheckedSats: number;
  /** Why it could not be read, each cause once; empty when every coin was. */
  uncheckedCauses: string[];
  /**
   * On coins that carry nothing and that an earlier transaction of this wallet was signed
   * for: it spends them, may still spend them, or the network freed them again.
   */
  heldSats: number;
}

interface CoinChecks {
  /** The check an action makes of a coin (`ordContentPorts`); rejects when it is unread. */
  classify: Parameters<typeof classifyFundingCoin>[0]['classify'];
  /** Which coins a transaction of this wallet holds, or held once (`SpentCoins`). */
  touched: TouchedCoins;
  /** Why a check rejected, in words an agent may read. */
  causeOf(error: unknown): string;
}

/**
 * Sums the coins an action chooses from, sorted by the reads of that choice: the SDK's
 * `classifyFundingCoin`, and the notes of the coins earlier transactions were signed for.
 * With it comes how the coins of `heldSats` are held.
 */
export async function coinSats(
  coins: readonly CoreFundingUtxo[],
  { classify, touched, causeOf }: CoinChecks
): Promise<{ sats: CoinSats; heldAs: HeldAs[]; hasFreed: boolean }> {
  const causes = new Set<string>();
  const heldAs: HeldAs[] = [];
  let hasFreed = false;
  const sats = { spendableSats: 0, protectedSats: 0, uncheckedSats: 0, heldSats: 0 };
  const scan = {
    async classify(outpoint: string) {
      try {
        return await classify(outpoint);
      } catch (err) {
        causes.add(causeOf(err));
        throw err;
      }
    },
  };

  async function count({ txid, vout, value }: CoreFundingUtxo) {
    const outpoint = `${txid}:${vout}`;
    const { bucket } = await classifyFundingCoin(scan, outpoint);
    const held = touched.held.get(outpoint);
    const isFreed = touched.freed.has(outpoint);
    if (bucket === 'assets') sats.protectedSats += value;
    else if (bucket !== 'clean') sats.uncheckedSats += value;
    else if (held !== undefined || isFreed) {
      sats.heldSats += value;
      if (held !== undefined) heldAs.push(held);
      hasFreed ||= isFreed;
    } else sats.spendableSats += value;
  }
  await Promise.all(coins.map(count));
  return { sats: { ...sats, uncheckedCauses: [...causes] }, heldAs, hasFreed };
}
