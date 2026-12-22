import { filterUneconomicalUtxos } from '@leather.io/bitcoin';
import type { OwnedUtxo } from '@leather.io/models';
import { createMoney } from '@leather.io/utils';

import { type OtherAddressFunds, otherAddressFunds } from '@shared/cat21/other-address-funds';
import { logger } from '@shared/logger';
import { mapLimited } from '@shared/utils/map-limited';

import { calculateMaxBitcoinSpend } from '@app/common/transactions/bitcoin/fees/calculate-max-bitcoin-spend';

import { coinOutpoint, planPlainSendCoins } from './plain-send-coins.model';
import type { CoinScan, ContentCheck } from './plain-send-coins.types';

/** The least the send form sends (`btcMinimumSpendValidator`). */
const leastSendSats = 546;

/** How long a refusal waits for the scans and the fee rate. */
const READ_WAIT_MS = 10_000;

/** How many coins a refusal scans at once. */
const MAX_PARALLEL_SCANS = 4;

interface SendableSatsArgs {
  /** The free coins at other addresses of the account. */
  coins: OwnedUtxo[];
  paymentAddress: string;
  contentCheck: ContentCheck;
  scanOf(coin: OwnedUtxo): CoinScan;
  /** The network's standard rate, which "Send max" pays. */
  feeRate: number;
}

/**
 * The sats of `coins` that "Send max" would send to the payment address, before
 * its fee: only coins the send form spends (`planPlainSendCoins`), only those
 * worth their own fee, and 0 when what is left is below the form's minimum.
 * Null while a coin is still being scanned.
 *
 * The coins are judged without those at the payment address: a fee only those
 * could pay moves nothing.
 *
 * @knipignore -- also read by the spec, which knip does not count.
 */
export function sendableSats({
  coins,
  paymentAddress,
  contentCheck,
  scanOf,
  feeRate,
}: SendableSatsArgs): number | null {
  const plan = planPlainSendCoins({ coinSet: 'known', coins, unchecked: [], contentCheck, scanOf });
  if (plan.status !== 'ready') return null;
  const utxos = plan.spendable;
  if (utxos.length === 0) return 0;
  const { amount } = calculateMaxBitcoinSpend({ address: paymentAddress, utxos, feeRate });
  if (amount.amount.isLessThan(leastSendSats)) return 0;
  const recipients = [{ address: paymentAddress, amount: createMoney(0, 'BTC') }];
  return filterUneconomicalUtxos({ utxos, feeRate, recipients }).reduce(
    (sum, coin) => sum + coin.value,
    0
  );
}

interface ReadOtherAddressFundsArgs
  extends Pick<SendableSatsArgs, 'coins' | 'paymentAddress' | 'contentCheck'> {
  classify(outpoint: string): Promise<Extract<CoinScan, { state: 'scanned' }>['classification']>;
  feeRates(): Promise<{ standard: { rate: number } }>;
}

async function readSendableSats(
  args: ReadOtherAddressFundsArgs,
  signal: AbortSignal
): Promise<number> {
  const { coins, contentCheck, classify, feeRates } = args;
  async function scan(coin: OwnedUtxo): Promise<[string, CoinScan]> {
    // Ends the whole read: no scan starts for an answer nobody waits for.
    signal.throwIfAborted();
    const outpoint = coinOutpoint(coin);
    try {
      return [outpoint, { state: 'scanned', classification: await classify(outpoint) }];
    } catch (err) {
      return [outpoint, { state: 'failed', reason: String(err) }];
    }
  }
  const [rates, scans] = await Promise.all([
    feeRates(),
    contentCheck === 'checked' ? mapLimited(coins, MAX_PARALLEL_SCANS, scan) : [],
  ]);
  const scanned = new Map(scans);
  const sats = sendableSats({
    ...args,
    feeRate: rates.standard.rate,
    scanOf: coin => scanned.get(coinOutpoint(coin)) ?? { state: 'scanning' },
  });
  if (sats === null) throw new Error('a coin was not scanned');
  return sats;
}

/**
 * The facts for a refusal, read when it is made: a scan per coin, a few at a
 * time, and the fee rate, nothing without such coins. Null when none could be sent, and when it
 * is not known in time: the refusal then goes out without them.
 */
export async function readOtherAddressFunds(
  args: ReadOtherAddressFundsArgs
): Promise<OtherAddressFunds | null> {
  if (args.coins.length === 0) return null;
  const reading = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), READ_WAIT_MS);
  });
  try {
    const sats = await Promise.race([readSendableSats(args, reading.signal), late]);
    return otherAddressFunds(sats, args.paymentAddress);
  } catch (err) {
    logger.error('The sats at other addresses could not be read', err);
    return null;
  } finally {
    clearTimeout(timer);
    reading.abort();
  }
}
