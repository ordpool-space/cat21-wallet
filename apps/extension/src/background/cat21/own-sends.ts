/**
 * The transactions this wallet sends itself, one record each, for as long as nobody knows
 * what became of them. Not in it: what a site or a seller gets signed, since somebody else
 * sends that. In `chrome.storage.session`, like the notes of the coins (`spent-coins.ts`)
 * and in the same queue: a record is written in the one call that writes those, before the
 * request leaves. They count for the wallet with the fingerprint of their account, whatever
 * its password is, and go in the same step as it (`goes-with-wallet.ts`).
 *
 * One record has two readers. The line on Home is over once the network knows the
 * transaction, once a block holds one of its coins, or once its coins are free and the
 * person closed the line. The note on the pages of a new send to the same recipient is over
 * only when the outcome is known (`outcome`): free coins do not say that. A mint of an agent
 * waits for the same, or until the person has minted there again knowing of it (`isKnown`).
 *
 * The network is asked about a transaction and its coins in one question, at each server it
 * was sent to (`SentOn`). That it does not know the transaction frees nothing here; only the
 * rule of `spent-coins.ts` does.
 *
 * The records of a chain belong together, whichever of its networks they were sent on: a
 * payment that may be out on an added mainnet is one on the built-in mainnet as well.
 */
import type { WalletDefaultNetworkConfigurationIds as NetworkIds } from '@leather.io/models';

import type { BroadcastOutcome } from '@shared/cat21/after-broadcast';
import type { OwnSendLine, SendOutcome, TriesToScript } from '@shared/cat21/own-send-lines';
import type { SendOrder } from '@shared/cat21/send-order';
import {
  type Payout,
  type SentOn,
  type SpendAttempt,
  isFixedNetworkId,
  isOutpoint,
  isSentOn,
  isTxid,
  lockTimeOf,
  payoutsOf,
  withSentOn,
} from '@shared/cat21/spent-outpoints';
import { logger } from '@shared/logger';
import { OWN_SENDS_KEY, SEND_AGAIN_KEY } from '@shared/storage/own-sends-keys';
import { fingerprintOf } from '@shared/storage/wallet-look';

import type { createOneAtATime } from './one-at-a-time';
import type { TransactionQuestion, Whereabouts } from './outspend-read';
import { type NetworkTransaction, isSamePayment } from './same-payment';
import { type AlsoStored, RELEASE_MS, type createSpentCoins } from './spent-coins';

/**
 * `open`: nobody knows. `sent`: the network took it or has known it. `overtaken`: a block
 * holds another transaction (`by`) with one of its coins, so it can never go through; the
 * other one is the same payment or not (`isSamePayment`).
 */
type Outcome =
  | { is: 'open' }
  | { is: 'sent' }
  | { is: 'overtaken'; by: string; isSamePayment: boolean };

interface OwnSend {
  txid: string;
  /** The transaction whose coins it spends again on purpose. */
  replacedTxid: string | null;
  accountId: string;
  network: NetworkIds;
  /** Where it was sent: more than one when it was sent again over another network. */
  sentOn: SentOn[];
  lockTime: number;
  outpoints: string[];
  payouts: Payout[];
  /** When it was sent last, or when its outcome was known. */
  at: number;
  outcome: Outcome;
  isOffHome: boolean;
  /** For a mint: the earlier sends to its recipient the person confirmed. */
  knownTries?: string[];
  /** The person has minted to its recipient since, knowing of it, so an agent may as well. */
  isKnown?: true;
}

/** The newest signed transaction that may be sent again, whole, as it was asked for. */
interface SendAgain {
  txid: string;
  network: NetworkIds;
  outpoints: string[];
  order: SendOrder;
}

/** Where a transaction is, and which server said that another one overtook it. */
type Found =
  | Exclude<Whereabouts, { is: 'overtaken' }>
  | (Extract<Whereabouts, { is: 'overtaken' }> & { saidBy: SentOn });

interface AccountOnNetwork {
  accountId: string;
  network: NetworkIds;
}

interface OwnSendsDeps {
  area: {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
  };
  inTurn: ReturnType<typeof createOneAtATime>;
  now(): number;
  coins: Pick<ReturnType<typeof createSpentCoins>, 'mayBeOut' | 'releaseOf' | 'touchedAmong'>;
  /** Asks the server it was sent to where a transaction is; rejects when it cannot tell. */
  readWhereabouts(sentOn: SentOn, question: TransactionQuestion): Promise<Whereabouts>;
  /** What a transaction spends and pays; rejects when that cannot be read. */
  readTransaction(sentOn: SentOn, txid: string): Promise<NetworkTransaction>;
  readUnlockId(): Promise<string | null>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOutcome(value: unknown): value is Outcome {
  if (!isRecord(value)) return false;
  if (value.is === 'overtaken') {
    return isTxid(value.by) && typeof value.isSamePayment === 'boolean';
  }
  return value.is === 'open' || value.is === 'sent';
}

function isPayout(value: unknown): value is Payout {
  return isRecord(value) && typeof value.script === 'string' && Number.isSafeInteger(value.sats);
}

interface SendsOfWallet {
  /** The name the wallet had at the last send. The accounts of `sends` tell whose they are. */
  walletId: string | null;
  sends: OwnSend[];
}

function isSendsOfWallet(value: unknown): value is SendsOfWallet {
  return (
    isRecord(value) &&
    (value.walletId === null || typeof value.walletId === 'string') &&
    Array.isArray(value.sends) &&
    value.sends.every(isOwnSend)
  );
}

function isOwnSend(value: unknown): value is OwnSend {
  return (
    isRecord(value) &&
    isTxid(value.txid) &&
    (value.replacedTxid === null || isTxid(value.replacedTxid)) &&
    typeof value.accountId === 'string' &&
    isFixedNetworkId(value.network) &&
    Array.isArray(value.sentOn) &&
    value.sentOn.every(isSentOn) &&
    Number.isSafeInteger(value.lockTime) &&
    Array.isArray(value.outpoints) &&
    value.outpoints.every(isOutpoint) &&
    Array.isArray(value.payouts) &&
    value.payouts.every(isPayout) &&
    Number.isSafeInteger(value.at) &&
    isOutcome(value.outcome) &&
    typeof value.isOffHome === 'boolean' &&
    (value.knownTries === undefined ||
      (Array.isArray(value.knownTries) && value.knownTries.every(isTxid))) &&
    (value.isKnown === undefined || value.isKnown === true)
  );
}

/** Only this module writes the entry, in one shape; anything else in it is not sent. */
function isSendAgain(value: unknown): value is SendAgain {
  return (
    isRecord(value) &&
    isTxid(value.txid) &&
    isFixedNetworkId(value.network) &&
    Array.isArray(value.outpoints) &&
    value.outpoints.every(isOutpoint) &&
    isRecord(value.order) &&
    typeof value.order.rawTx === 'string' &&
    typeof value.order.unlockId === 'string'
  );
}

function isOpen({ outcome }: OwnSend) {
  return outcome.is === 'open';
}

/** The record once its outcome is known: whom it paid is of no use any more. */
function ended(send: OwnSend, outcome: Exclude<Outcome, { is: 'open' }>, at: number): OwnSend {
  const { knownTries: _known, ...rest } = send;
  return { ...rest, outcome, at, payouts: [], isOffHome: true };
}

function isPaying({ payouts }: Pick<OwnSend, 'payouts'>, script: string | undefined) {
  return payouts.some(payout => payout.script === script);
}

/** What became of a try; null while nobody knows. */
function outcomeOf({ txid, outcome }: OwnSend): SendOutcome | null {
  switch (outcome.is) {
    case 'open':
      return null;
    case 'sent':
      return { txid, became: 'sent', by: null };
    case 'overtaken':
      return { txid, became: outcome.isSamePayment ? 'sent' : 'never', by: outcome.by };
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

const MINUTE_MS = 60_000;

export function createOwnSends(deps: OwnSendsDeps) {
  const { area, inTurn, now, coins, readWhereabouts, readTransaction, readUnlockId } = deps;
  const underway = new Set<string>();
  const looks = new Map<string, Promise<Map<string, Whereabouts>>>();

  function keyOf({ network, txid }: Pick<OwnSend, 'network' | 'txid'>) {
    return `${network} ${txid}`;
  }

  /** The stored records with their wallet; null when nothing was sent, or the wallet went. */
  async function loadOfWallet(): Promise<SendsOfWallet | null> {
    const stored = (await area.get(OWN_SENDS_KEY))[OWN_SENDS_KEY] ?? null;
    if (stored !== null && !isSendsOfWallet(stored)) throw new Error('own-sends-unreadable');
    return stored;
  }
  async function load(): Promise<OwnSend[]> {
    return (await loadOfWallet())?.sends ?? [];
  }
  async function loadSendAgain(): Promise<SendAgain | null> {
    const stored = (await area.get(SEND_AGAIN_KEY))[SEND_AGAIN_KEY];
    return isSendAgain(stored) ? stored : null;
  }

  /** Changes the records, and forgets the signed transaction once its own is over. */
  async function change(step: (sends: OwnSend[]) => OwnSend[]): Promise<void> {
    await inTurn(async () => {
      const stored = await loadOfWallet();
      const sends = step(stored?.sends ?? []);
      const again = await loadSendAgain();
      const isStillOpen = sends.some(
        send => again && keyOf(send) === keyOf(again) && isOpen(send) && !send.isOffHome
      );
      await area.set({
        // Without them the wallet went meanwhile, and nothing of it is written again.
        ...(stored ? { [OWN_SENDS_KEY]: { ...stored, sends } } : {}),
        ...(again && !isStillOpen ? { [SEND_AGAIN_KEY]: null } : {}),
      });
    });
  }
  /** Forgets the signed transaction, when it is still the one with this id. */
  async function forgetSendAgain(txid: string): Promise<void> {
    await inTurn(async () => {
      if ((await loadSendAgain())?.txid === txid) await area.set({ [SEND_AGAIN_KEY]: null });
    });
  }
  function changeOne(txidKey: string, to: (send: OwnSend) => OwnSend) {
    return change(sends => sends.map(send => (keyOf(send) === txidKey ? to(send) : send)));
  }

  /**
   * The transaction went out. If it is a mint, the person knew of the sends they confirmed
   * before it: each counts only while it is open, of the same account and network, and pays
   * the same recipient, whom a mint pays with its first output.
   */
  function becomeSent(txidKey: string) {
    return change(sends => {
      const mint = sends.find(send => keyOf(send) === txidKey);
      if (!mint) return sends;
      const [recipient] = mint.payouts;
      return sends.map(send => {
        if (send === mint) return ended(send, { is: 'sent' }, now());
        const isKnown =
          mint.knownTries?.includes(send.txid) === true &&
          isOpen(send) &&
          isPaying(send, recipient?.script) &&
          send.accountId === mint.accountId &&
          send.network === mint.network;
        return isKnown ? { ...send, isKnown } : send;
      });
    });
  }

  /** Its last try ended now, as in the notes of its coins. */
  function stayOpen(attempt: SpendAttempt) {
    return changeOne(keyOf(attempt), send => (isOpen(send) ? { ...send, at: now() } : send));
  }

  /** Without it, or without the room for it, the same transaction is not offered again. */
  async function keepToSendAgain({ txid, network, outpoints }: SpendAttempt, order: SendOrder) {
    if (order.unlockId === null) return;
    const again: SendAgain = { txid, network, outpoints, order };
    try {
      await inTurn(() => area.set({ [SEND_AGAIN_KEY]: again }));
      // Locked meanwhile: the signature belongs to the unlock that is over.
      if ((await readUnlockId()) !== order.unlockId) await forgetSendAgain(txid);
    } catch (err) {
      logger.error('The signed transaction was not kept to be sent again', err);
    }
  }

  function ofAccount(sends: OwnSend[], { accountId, network }: AccountOnNetwork) {
    return sends
      .filter(send => send.accountId === accountId && send.network === network)
      .sort((a, b) => b.at - a.at);
  }

  /**
   * Where a transaction is by the word of every server it was sent to: one that knows it, or
   * the block that overtook it, is enough. Only all of them together do not know it; null when
   * one did not answer.
   */
  async function whereaboutsOf({
    txid,
    replacedTxid,
    outpoints,
    sentOn,
  }: OwnSend): Promise<Found | null> {
    let isOneSilent = false;
    let isReplacedKnown = false;
    for (const where of sentOn) {
      try {
        const found = await readWhereabouts(where, { txid, replacedTxid, outpoints });
        if (found.is === 'known') return found;
        if (found.is === 'overtaken') return { ...found, saidBy: where };
        isReplacedKnown ||= found.isReplacedKnown;
      } catch (err) {
        isOneSilent = true;
        logger.error('The network did not say whether it knows a transaction', err);
      }
    }
    return isOneSilent ? null : { is: 'unknown', isReplacedKnown };
  }

  /** Asks where one transaction is and keeps what is final; null when nobody could tell. */
  async function lookForOne(send: OwnSend): Promise<Whereabouts | null> {
    const found = await whereaboutsOf(send);
    if (found?.is === 'known') {
      await becomeSent(keyOf(send));
    } else if (found?.is === 'overtaken') {
      const { by, saidBy } = found;
      const other = await readTransaction(saidBy, by).catch((err: unknown) => {
        // It stays open for a new send to the same recipient, which is the safe side.
        logger.error('What another transaction pays could not be read', err);
        return null;
      });
      await changeOne(keyOf(send), one => {
        if (other === null) return { ...one, isOffHome: true };
        const isSame = isSamePayment(one, other);
        return ended(one, { is: 'overtaken', by, isSamePayment: isSame }, now());
      });
    }
    return found;
  }

  async function lookNow(owner: AccountOnNetwork): Promise<Map<string, Whereabouts>> {
    const answers = new Map<string, Whereabouts>();
    const open = ofAccount(await inTurn(load), owner).filter(
      send => isOpen(send) && !underway.has(keyOf(send))
    );
    for (const send of open) {
      // One after another: the server gets one question at a time.
      const found = await lookForOne(send);
      if (found) answers.set(send.txid, found);
      // Its coins come free by the rule of their own.
      if (found?.is === 'unknown' && !send.isOffHome) await coins.touchedAmong(send.outpoints);
    }
    return answers;
  }

  /** One look at a time per account and network, shared by all windows. */
  function look(owner: AccountOnNetwork): Promise<Map<string, Whereabouts>> {
    const key = `${owner.network} ${owner.accountId}`;
    const running = looks.get(key);
    if (running) return running;
    const looking = lookNow(owner).finally(() => looks.delete(key));
    looks.set(key, looking);
    return looking;
  }

  async function lineOf(
    send: OwnSend,
    found: Whereabouts | undefined,
    again: SendAgain | null
  ): Promise<OwnSendLine | null> {
    const { txid, outpoints, at } = send;
    if (underway.has(keyOf(send))) return { state: 'sending', txid, at };
    const release = await coins.releaseOf(txid, outpoints);
    // Another one of its line was sent after it, which has its own record.
    if (release === 'replaced') return null;
    if (release === 'free') return { state: 'freed', txid, at };
    return {
      state: 'unclear',
      txid,
      at,
      canSendAgain: again !== null && keyOf(again) === keyOf(send),
      minutes: found ? Math.max(1, Math.ceil((release - now()) / MINUTE_MS)) : null,
      isFirstWaiting: found?.is === 'unknown' && found.isReplacedKnown,
    };
  }

  /** The signed transaction, while the wallet is in the unlock it was signed in. */
  async function sendAgainOfThisUnlock(): Promise<SendAgain | null> {
    const again = await inTurn(loadSendAgain);
    return again && again.order.unlockId === (await readUnlockId()) ? again : null;
  }

  function holdingAgent(sends: OwnSend[], owner: AccountOnNetwork, script: string): string[] {
    return ofAccount(sends, owner)
      .filter(send => isOpen(send) && !send.isKnown && isPaying(send, script))
      .map(({ txid }) => txid);
  }

  return {
    /** The transaction is under way from here on, until `isOver`. */
    begins(attempt: SpendAttempt) {
      underway.add(keyOf(attempt));
    },
    isOver(attempt: SpendAttempt) {
      underway.delete(keyOf(attempt));
    },

    /**
     * The record of a transaction, for the one call that notes its coins. Runs inside the
     * step of `SpentCoins.hold` and so in the queue already. Rejects when the records
     * cannot be read: nothing is sent then.
     */
    async recordOf(attempt: SpendAttempt, order: SendOrder): Promise<AlsoStored> {
      const { txid, network, sentOn, accountId, outpoints } = attempt;
      const { walletId } = order;
      const stored = await loadOfWallet();
      // What another wallet left behind is not of this one. The same words with a new password
      // are the same wallet under another name, so the fingerprint decides.
      const before = (stored?.sends ?? []).filter(
        send => fingerprintOf(send.accountId) === fingerprintOf(accountId)
      );
      const again = await loadSendAgain();
      const earlier = before.find(send => keyOf(send) === keyOf(attempt));
      function isSharing(coins: readonly string[]) {
        return coins.some(outpoint => outpoints.includes(outpoint));
      }
      const kept = before
        .filter(send => send !== earlier && (isOpen(send) || now() - send.at < RELEASE_MS))
        // Its coins were free and are used again now, so Home says that no more.
        .map(send =>
          order.replacedTxid === null && send.network === network && isSharing(send.outpoints)
            ? { ...send, isOffHome: true }
            : send
        );
      const fresh: OwnSend = {
        txid,
        replacedTxid: order.replacedTxid,
        accountId,
        network,
        sentOn: withSentOn(earlier?.sentOn ?? [], sentOn),
        lockTime: lockTimeOf(order.rawTx),
        outpoints,
        payouts: payoutsOf(order.rawTx),
        at: now(),
        outcome: { is: 'open' },
        isOffHome: false,
        ...(order.knownTries ? { knownTries: order.knownTries } : {}),
      };
      // What the network has known once stays known.
      const next = earlier?.outcome.is === 'sent' ? earlier : fresh;
      const isTaken =
        again !== null && keyOf(again) !== keyOf(attempt) && isSharing(again.outpoints);
      return {
        entries: {
          [OWN_SENDS_KEY]: { walletId, sends: [...kept, next] },
          ...(isTaken ? { [SEND_AGAIN_KEY]: null } : {}),
        },
        ifRefused: {
          [OWN_SENDS_KEY]: { walletId, sends: before },
          ...(isTaken ? { [SEND_AGAIN_KEY]: again } : {}),
        },
      };
    },

    /**
     * Keeps what became of a try, after its coins were settled. It never rejects, since the
     * transaction may be out: a change the storage does not take leaves the record open.
     */
    async settled(attempt: SpendAttempt, outcome: BroadcastOutcome, order: SendOrder) {
      // Not under way any more once a window hears of the change below.
      underway.delete(keyOf(attempt));
      try {
        if (outcome === 'sent') {
          await becomeSent(keyOf(attempt));
        } else if (outcome === 'refused') {
          // An earlier try of the same transaction may still be out.
          if (await coins.mayBeOut(attempt.txid)) await stayOpen(attempt);
          else await change(sends => sends.filter(send => keyOf(send) !== keyOf(attempt)));
        } else {
          await keepToSendAgain(attempt, order);
          await stayOpen(attempt);
        }
      } catch (err) {
        logger.error('What became of a transaction was not stored; it stays open', err);
      }
    },

    /** The transactions of an account that Home tells about, newest first, looked for now. */
    async linesOf(owner: AccountOnNetwork): Promise<OwnSendLine[]> {
      const answers = await look(owner);
      const again = await sendAgainOfThisUnlock();
      const shown = ofAccount(await inTurn(load), owner).filter(
        send => isOpen(send) && !send.isOffHome
      );
      const lines = await Promise.all(
        shown.map(send => lineOf(send, answers.get(send.txid), again))
      );
      // The signed bytes go when the coins are free.
      const isFreed = lines.some(line => line?.state === 'freed' && line.txid === again?.txid);
      if (again && isFreed) await forgetSendAgain(again.txid);
      return lines.filter(line => line !== null);
    },

    /** The order to send again; null when it is not there for this account, network and unlock. */
    async orderToSendAgain(owner: AccountOnNetwork, txid: string): Promise<SendOrder | null> {
      const again = await sendAgainOfThisUnlock();
      if (!again || again.txid !== txid || again.network !== owner.network) return null;
      return again.order.accountId === owner.accountId ? again.order : null;
    },

    /** Closes the line of a transaction whose coins are free; its outcome stays open. */
    async close({ network }: AccountOnNetwork, txid: string): Promise<void> {
      const key = keyOf({ network, txid });
      const send = (await inTurn(load)).find(one => keyOf(one) === key);
      if (!send || (await coins.releaseOf(txid, send.outpoints)) !== 'free') return;
      await changeOne(key, one => ({ ...one, isOffHome: true }));
    },

    /** The sends of an account that paid `script`, any amount, looked for now. */
    async triesTo(owner: AccountOnNetwork, script: string): Promise<TriesToScript> {
      await look(owner);
      const sends = ofAccount(await inTurn(load), owner);
      return {
        open: sends.filter(send => isOpen(send) && isPaying(send, script)).map(({ txid }) => txid),
        ended: sends.map(outcomeOf).filter(ended => ended !== null),
      };
    },

    /**
     * The sends that hold up a mint of an agent to `script`: nobody knows what became of
     * them, and the person has not minted there since, knowing of them. The network is asked
     * when there are any. Rejects when that cannot be read. It waits for no other send,
     * whose record may come a moment later: what decides is `holdingUpAgentNow`.
     */
    async holdingUpAgent(owner: AccountOnNetwork, script: string): Promise<string[]> {
      if (holdingAgent(await load(), owner, script).length === 0) return [];
      await look(owner);
      return holdingAgent(await load(), owner, script);
    },

    /** The same as it is stored, for the step that notes the coins, which has the turn. */
    async holdingUpAgentNow(owner: AccountOnNetwork, script: string): Promise<string[]> {
      return holdingAgent(await load(), owner, script);
    },
  };
}
