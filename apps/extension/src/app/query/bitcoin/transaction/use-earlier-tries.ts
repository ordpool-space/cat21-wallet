import { useCallback, useState } from 'react';

import { hex } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toScureNetwork } from 'ordpool-sdk/core';

import { askOpenSends, askTriesTo } from '@shared/cat21/send-messages';

import { toNetworkLabel } from '@app/pages/cat21-confirm/cat21-rpc-deps.helper';
import { toSdkNetwork } from '@app/pages/cat21-confirm/resolve-cat-funding-utxo';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { LOOK_AGAIN_MS, connect, useOnSendRecordsChange, useShownWallet } from './use-own-sends';

/** Starts with `cat21-ord-`, so the persisted query cache leaves it out: the key holds a script. */
const earlierTriesQuery = 'cat21-ord-earlier-tries';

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

/** The output script of an address as hex; null without an address of this network. */
function scriptOf(address: string, mode: string): string | null {
  try {
    const network = toScureNetwork(toSdkNetwork(toNetworkLabel(mode)));
    return hex.encode(btc.OutScript.encode(btc.Address(network).decode(address)));
  } catch {
    // Nothing is built for such a recipient, so there is nothing to pay twice.
    return null;
  }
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
 * A mint tells about an earlier one for as long as Home does. A payment does until the outcome
 * is known, also after its coins are free, and names one to another recipient too.
 */
export function useEarlierTries({ recipients, next, isPaused }: EarlierTriesArgs) {
  const wallet = useShownWallet();
  const { mode } = useCurrentNetwork().chain.bitcoin;
  const scripts = [...new Set(recipients.map(address => scriptOf(address, mode)))]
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
    const open = [...new Set(answers.flatMap(tries => tries.open))];
    const ended = answers.flatMap(tries => tries.ended);
    const before = client.getQueryData<Tries>(queryKey);
    const onHome = lines.map(({ txid }) => txid);
    const same = next === 'mint' ? open.filter(txid => onHome.includes(txid)) : open;
    const elsewhere = next === 'payment' ? onHome.filter(txid => !open.includes(txid)) : [];
    const told = before?.told ?? [];
    const isSent =
      before?.isSent === true ||
      ended.some(({ txid, became }) => became === 'sent' && told.includes(txid));
    return { same, elsewhere, told: [...new Set([...told, ...same, ...elsewhere])], isSent };
  }

  const { data, error, isPending, refetch } = useQuery({
    queryKey,
    queryFn: read,
    enabled: isAsked && !isPaused,
    retry: false,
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

  const found = error ? 'unreadable' : earlierTryOf(data);
  const isTickNeeded = found === 'same-recipient' || found === 'unreadable';

  const about = JSON.stringify([wallet, scripts, found, data?.same]);
  const [tick, setTick] = useState({ about, isTicked: false });
  if (tick.about !== about) setTick({ about, isTicked: false });
  const isTicked = tick.about === about && tick.isTicked;

  const isReading = isAsked && isPending && !error;

  return {
    found,
    isReading,
    isTickNeeded,
    isTicked,
    onTick: (isSet: boolean) => setTick({ about, isTicked: isSet }),
    /** The tick has served its one signature. */
    spendTick: () => setTick({ about, isTicked: false }),
    holdsSend: isAsked && (isReading || (isTickNeeded && !isTicked)),
  };
}
