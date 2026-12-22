/**
 * The agent's coins in the service worker: the 30 s read (`agent-utxo-cache.ts`)
 * without the coins this wallet's broadcasts spent (`spent-coins.ts`). They are
 * taken out of every answer when it is handed out, so a read that was running
 * or already kept at the broadcast does not hand one out either.
 */
import type { UtxoTotals } from '@leather.io/services';

import type { SpendOutcome } from '@shared/cat21/spent-outpoints';

import { createAgentUtxoCache } from './agent-utxo-cache';
import { type CoinListing, createSpentCoins } from './spent-coins';

interface CoinAccount {
  fingerprint: string;
  descriptor: string;
}

type AgentCoinsDeps = Parameters<typeof createSpentCoins>[0] & {
  /** Reads the account's coins from the network (`UtxosService.getDescriptorUtxos`). */
  scan(account: CoinAccount): Promise<UtxoTotals>;
};

function outpointOf({ txid, vout }: { txid: string; vout: number }): string {
  return `${txid}:${vout}`;
}

/** A coin a pending transaction spends is the account's, and no longer unspent. */
function listingOf(totals: UtxoTotals): CoinListing {
  const outbound = new Set(totals.outbound.map(outpointOf));
  const known = new Set([...totals.confirmed, ...totals.inbound].map(outpointOf));
  return {
    known: new Set([...known, ...outbound]),
    unspent: new Set([...known].filter(outpoint => !outbound.has(outpoint))),
  };
}

/** Takes the spent coins out of every bucket; they count nowhere. */
function withoutSpent(totals: UtxoTotals, spent: ReadonlySet<string>): UtxoTotals {
  function isLeft(utxo: { txid: string; vout: number }) {
    return !spent.has(outpointOf(utxo));
  }
  return {
    confirmed: totals.confirmed.filter(isLeft),
    inbound: totals.inbound.filter(isLeft),
    outbound: totals.outbound.filter(isLeft),
    protected: totals.protected.filter(isLeft),
    dust: totals.dust.filter(isLeft),
    unspendable: totals.unspendable.filter(isLeft),
    available: totals.available.filter(isLeft),
    unchecked: totals.unchecked.filter(({ utxo }) => isLeft(utxo)),
  };
}

export function createAgentCoins({ scan, area, now, isUnspent }: AgentCoinsDeps) {
  const spentCoins = createSpentCoins({ area, now, isUnspent });
  function keyOf({ fingerprint, descriptor }: CoinAccount) {
    return `${fingerprint} ${descriptor}`;
  }
  const cache = createAgentUtxoCache({
    read: (account: CoinAccount) =>
      spentCoins.duringRead(keyOf(account), () => scan(account), listingOf),
    keyOf,
    now,
  });
  return {
    /** The account's coins the agent may count and spend. */
    async read(account: CoinAccount): Promise<UtxoTotals> {
      const totals = await cache.get(account);
      const spent = await spentCoins.spentAmong(
        [...totals.confirmed, ...totals.inbound].map(outpointOf)
      );
      return withoutSpent(totals, spent);
    },
    /** Takes in a broadcast that went out or may have: its coins, and the end of the kept read. */
    broadcastSpent(outpoints: readonly string[], outcome: SpendOutcome): Promise<void> {
      cache.drop();
      return spentCoins.remember(outpoints, outcome);
    },
    spentAmong: spentCoins.spentAmong,
  };
}
