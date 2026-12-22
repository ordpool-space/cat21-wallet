/**
 * The agent's coins in the service worker: the 30 s read (`agent-utxo-cache.ts`)
 * without the coins this wallet's broadcasts spent (`spent-coins.ts`). They are
 * taken out of every answer when it is handed out, so a read that was running
 * or already kept at the broadcast does not hand one out either.
 */
import type { UtxoTotals } from '@leather.io/services';

import { refusalOf, spentCoinText } from '@shared/cat21/spent-coin-refusals';
import type { SpendAttempt, SpendOutcome } from '@shared/cat21/spent-outpoints';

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

/** What one agent call asks about its coins. */
export interface AgentCallCoins {
  /** Which of these outpoints a broadcast of this wallet spent or may have; rejects when unknown. */
  spentAmong(outpoints: readonly string[]): Promise<ReadonlyMap<string, SpendOutcome>>;
  /**
   * Notes the coins of the call's own transaction before it is sent. It rejects,
   * and nothing may be sent, when another broadcast has one of them or the note
   * is not stored.
   */
  hold(attempt: SpendAttempt): Promise<void>;
}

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
function withoutSpent(totals: UtxoTotals, spent: ReadonlyMap<string, SpendOutcome>): UtxoTotals {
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
      // A coin spent while the read runs stays out, whatever releases it meanwhile.
      const mark = spentCoins.mark();
      const totals = await cache.get(account);
      const spent = await spentCoins.spentAmong(
        [...totals.confirmed, ...totals.inbound].map(outpointOf),
        mark
      );
      return withoutSpent(totals, spent);
    },
    /**
     * The spent coins as one agent call asks for them, started before it reads a
     * coin or a cat: a coin spent after that is spent for this call, even when a
     * read of the account has released it since.
     */
    startCall(): AgentCallCoins {
      const mark = spentCoins.mark();
      return {
        spentAmong: outpoints => spentCoins.spentAmong(outpoints, mark),
        async hold(attempt) {
          let taken: SpendOutcome | null;
          try {
            taken = await spentCoins.holdForAgent(attempt, mark);
          } catch {
            throw new Error(spentCoinText('spent-coins-unreadable', 'sent'));
          }
          if (taken) throw new Error(spentCoinText(refusalOf(taken), 'sent'));
        },
      };
    },
    /**
     * Notes what became of a broadcast, the agent's or a person's; a person's is
     * noted as `unclear` before it is sent. One that went out or may have also
     * ends the reuse of the kept read. Answers whether the note is stored.
     */
    settle(attempt: SpendAttempt, outcome: SpendOutcome | 'refused'): Promise<boolean> {
      if (outcome !== 'refused') cache.drop();
      return spentCoins.note(attempt, outcome);
    },
  };
}
