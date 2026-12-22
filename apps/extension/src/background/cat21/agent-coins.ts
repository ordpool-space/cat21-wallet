/**
 * The agent's coins in the service worker: the 30 s read (`agent-utxo-cache.ts`)
 * without the coins this wallet's broadcasts spent (`spent-coins.ts`). They are
 * taken out of every answer when it is handed out, so a read that was running
 * or already kept at the broadcast does not hand one out either; they are named
 * apart as `held`, so the agent does not take them for missing money.
 */
import { type UtxoTotals, paysSameScript } from '@leather.io/services';

import { type HeldCoins, heldCoins } from '@shared/cat21/held-coins';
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

interface HeldCoin {
  utxo: UtxoTotals['available'][number];
  outcome: SpendOutcome;
}

/** The account's coins without the spent ones, and those of them that would count otherwise. */
interface AgentUtxos extends UtxoTotals {
  held: HeldCoin[];
}

/**
 * The spent coins the chain still lists as unspent and worth spending: a pending
 * transaction's inputs are gone, not held, and dust counts nowhere either.
 */
function heldOf(totals: UtxoTotals, spent: ReadonlyMap<string, SpendOutcome>): HeldCoin[] {
  const never = new Set([...totals.outbound, ...totals.dust].map(outpointOf));
  const listed = new Map(
    [...totals.available, ...totals.protected].map(utxo => [outpointOf(utxo), utxo])
  );
  return [...listed].flatMap(([outpoint, utxo]) => {
    const outcome = never.has(outpoint) ? undefined : spent.get(outpoint);
    return outcome ? [{ utxo, outcome }] : [];
  });
}

/** What is held back of the coins at `address`, the only ones an action pays with. */
export function heldAt({ held }: AgentUtxos, address: string): HeldCoins | null {
  return heldCoins(
    held
      .filter(({ utxo }) => paysSameScript(utxo.address, address))
      .map(({ utxo, outcome }) => ({ value: utxo.value, outcome }))
  );
}

/** Takes the spent coins out of every bucket. */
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
    async read(account: CoinAccount): Promise<AgentUtxos> {
      // A coin spent while the read runs stays out, whatever releases it meanwhile.
      const mark = spentCoins.mark();
      const totals = await cache.get(account);
      const spent = await spentCoins.spentAmong(
        [...totals.confirmed, ...totals.inbound].map(outpointOf),
        mark
      );
      return { ...withoutSpent(totals, spent), held: heldOf(totals, spent) };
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
     * What became of the broadcast that spent `outpoint`, for a page that read
     * its coins from `since` on (milliseconds since the epoch); null when none did.
     */
    async spentSince(outpoint: string, since: number): Promise<SpendOutcome | null> {
      const spent = await spentCoins.spentAmong([outpoint], spentCoins.markAt(since));
      return spent.get(outpoint) ?? null;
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
