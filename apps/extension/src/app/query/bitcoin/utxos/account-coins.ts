import type { OwnedUtxo } from '@leather.io/models';
import { type AccountRequest, type UtxoTotals, getUtxosService } from '@leather.io/services';

import { askTouchedAmong } from '@shared/cat21/send-messages';
import { type HeldAs, worstOf } from '@shared/cat21/spent-outpoints';

/** An account's coins, without the ones a transaction of this wallet holds. */
export interface AccountCoins extends UtxoTotals {
  /**
   * What became of the transactions that hold coins which would pay for a send
   * otherwise: `sent` when any of them is known to be out, null without such a coin.
   */
  held?: HeldAs | null;
  /** Those coins; none is named while `held` is null. */
  heldCoins?: OwnedUtxo[];
}

function outpointOf({ txid, vout }: { txid: string; vout: number }): string {
  return `${txid}:${vout}`;
}

type AskTouched = (outpoints: string[]) => ReturnType<typeof askTouchedAmong>;

/**
 * Takes the coins the service worker noted for a transaction of this wallet out of
 * what can be spent, and names the ones the network freed again (`isFreedAgain`),
 * which pay only when the others do not. A server that does not know a transaction
 * yet still lists its coins as free. Rejects when the service worker cannot tell.
 */
export async function withoutHeldCoins(
  totals: UtxoTotals,
  askTouched: AskTouched
): Promise<AccountCoins> {
  const spendable = [...totals.available, ...totals.protected];
  if (spendable.length === 0) return { ...totals, held: null };
  const { held, freed } = await askTouched(spendable.map(outpointOf));
  if (held.size === 0 && freed.size === 0) return { ...totals, held: null };

  function split<T extends UtxoTotals['available'][number]>(coins: T[]) {
    return coins
      .filter(coin => !held.has(outpointOf(coin)))
      .map(coin => (freed.has(outpointOf(coin)) ? { ...coin, isFreedAgain: true } : coin));
  }
  const known = new Set(totals.outbound.map(outpointOf));
  const heldCoins = totals.available.filter(coin => held.has(outpointOf(coin)));
  return {
    ...totals,
    available: split(totals.available),
    protected: split(totals.protected),
    unchecked: totals.unchecked.filter(({ utxo }) => !held.has(outpointOf(utxo))),
    outbound: [
      ...totals.outbound,
      ...spendable.filter(coin => held.has(outpointOf(coin)) && !known.has(outpointOf(coin))),
    ],
    held: worstOf(heldCoins.flatMap(coin => held.get(outpointOf(coin)) ?? [])),
    ...(heldCoins.length > 0 ? { heldCoins } : {}),
  };
}

/** The one read of an account's coins for a window. */
export async function readAccountCoins(
  request: AccountRequest,
  signal?: AbortSignal
): Promise<AccountCoins> {
  return withoutHeldCoins(await getUtxosService().getAccountUtxos(request, signal), outpoints =>
    askTouchedAmong(info => chrome.runtime.connect(info), outpoints)
  );
}
