import { useCallback, useState } from 'react';

import { useQuery, useQueryClient } from '@tanstack/react-query';

import { askOpenSends, askTriesTo } from '@shared/cat21/send-messages';

import { toNetworkLabel } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import { outputScriptOf } from '@app/pages/cat21-confirm/output-script-of';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { LOOK_AGAIN_MS, connect, useOnSendRecordsChange, useShownWallet } from './use-own-sends';

/** Starts with `cat21-ord-`, so the persisted query cache leaves it out: the key holds a script. */
const earlierTriesQuery = 'cat21-ord-earlier-tries';

const ASK_AGAIN_MS = 1_000;

/** What the person is about to do; `signature`: a site's transaction, which the wallet sends. */
export type NextSend = 'mint' | 'payment' | 'signature';

/**
 * `same-recipient` and `elsewhere`: an earlier transaction may have been sent, to the address
 * of this one or to another. `sent`: one of those this window told about is sent, and no other
 * is open.
 */
type EarlierTry = 'none' | 'same-recipient' | 'elsewhere' | 'sent' | 'unreadable';

interface Tries {
  /** Which may have been sent to the recipient, and which to somebody else. */
  same: string[];
  elsewhere: string[];
  /** Every transaction this window has told about. */
  told: string[];
  isSent: boolean;
}

function earlierTryOf(tries: Tries | undefined): EarlierTry {
  if (!tries) return 'none';
  if (tries.same.length > 0) return 'same-recipient';
  if (tries.elsewhere.length > 0) return 'elsewhere';
  return tries.isSent ? 'sent' : 'none';
}

interface EarlierTriesArgs {
  /** Whom the next transaction pays; empty when it needs no look at earlier ones. */
  recipients: readonly string[];
  next: NextSend;
  /** This window's own transaction is under way, so its record is no earlier one. */
  isPaused: boolean;
}

/**
 * Whether an earlier transaction of this account may have been sent, before the next one
 * leaves. Only an outcome nobody knows counts, never a transaction that waits for a block.
 *
 * To the same recipient (one of several is enough), or when that cannot be read, the person
 * confirms that they know it (`isTickNeeded`): the send waits for the tick, and for the first
 * answer. The tick is for what the window says at that moment and for one signature. It goes
 * with another account, network, recipient or earlier transaction, and with `spendTick` at the
 * click.
 *
 * An earlier one counts until its outcome is known, also after its coins are free and its line
 * on Home is closed. Before a payment, one to another recipient is named too while Home does.
 */
export function useEarlierTries({ recipients, next, isPaused }: EarlierTriesArgs) {
  const wallet = useShownWallet();
  const { mode } = useCurrentNetwork().chain.bitcoin;
  const scripts = [
    ...new Set(recipients.map(address => outputScriptOf(address, toNetworkLabel(mode)))),
  ]
    .filter(script => script !== null)
    .sort();
  const client = useQueryClient();
  const queryKey = [earlierTriesQuery, wallet, next, scripts];
  const isAsked = scripts.length > 0;

  async function read(): Promise<Tries> {
    const [lines, ...answers] = await Promise.all([
      askOpenSends(connect, wallet),
      ...scripts.map(script => askTriesTo(connect, wallet, script)),
    ]);
    const same = [...new Set(answers.flatMap(tries => tries.open))];
    const ended = answers.flatMap(tries => tries.ended);
    const before = client.getQueryData<Tries>(queryKey);
    const onHome = lines.map(({ txid }) => txid);
    const elsewhere = next === 'payment' ? onHome.filter(txid => !same.includes(txid)) : [];
    const told = before?.told ?? [];
    const isSent =
      before?.isSent === true ||
      ended.some(({ txid, became }) => became === 'sent' && told.includes(txid));
    return { same, elsewhere, told: [...new Set([...told, ...same, ...elsewhere])], isSent };
  }

  const { data, error, errorUpdateCount, isPending, refetch } = useQuery({
    queryKey,
    queryFn: read,
    enabled: isAsked && !isPaused,
    // A site's transaction has no box to tick, so one lost answer is asked for again before it
    // counts as unreadable.
    retry: next === 'signature' ? 1 : false,
    retryDelay: ASK_AGAIN_MS,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: LOOK_AGAIN_MS,
    refetchIntervalInBackground: false,
    // The service worker answers, also while the browser is offline.
    networkMode: 'always',
  });
  const readAgain = useCallback(() => {
    if (isAsked && !isPaused) void refetch();
  }, [isAsked, isPaused, refetch]);
  useOnSendRecordsChange(readAgain);

  // Asked again after no answer at all, the query is pending as at first. What the window said
  // stands until the new answer is in.
  const isUnreadable = error !== null || (isPending && errorUpdateCount > 0);
  const found = isUnreadable ? 'unreadable' : earlierTryOf(data);
  const isTickNeeded = found === 'same-recipient' || found === 'unreadable';

  const about = JSON.stringify([wallet, scripts, found, data?.same]);
  const [tick, setTick] = useState({ about, isTicked: false });
  if (tick.about !== about) setTick({ about, isTicked: false });
  const isTicked = tick.about === about && tick.isTicked;

  const isReading = isAsked && isPending && !isUnreadable;

  return {
    found,
    isReading,
    isTickNeeded,
    isTicked,
    onTick: (isSet: boolean) => setTick({ about, isTicked: isSet }),
    /**
     * The tick has served its one signature. Answers which transactions the window named with
     * it: none without a tick, and none when it could not read them.
     */
    spendTick(): string[] {
      setTick({ about, isTicked: false });
      return isTicked && found === 'same-recipient' && data ? data.same : [];
    },
    holdsSend: isAsked && (isReading || (isTickNeeded && !isTicked)),
  };
}
