import { inject, injectable } from 'inversify';

import { btcAsset } from '@leather.io/constants';
import { AccountAddresses, BtcBalance, MarketData } from '@leather.io/models';
import {
  aggregateBtcBalances,
  baseCurrencyAmountInQuote,
  createBtcBalance,
  createMoney,
} from '@leather.io/utils';

import type { SettingsService } from '../infrastructure/settings/settings.service';
import { Types } from '../inversify.types';
import { MarketDataService } from '../market/market-data.service';
import { AccountRequest } from '../types/request.types';
import { type UncheckedUtxo, type UtxoTotals, UtxosService } from '../utxos/utxos.service';
import { sumUtxoValues } from '../utxos/utxos.utils';

export interface QuotedBtcBalance {
  btc: BtcBalance;
  quote: BtcBalance;
}

export interface AccountQuotedBtcBalance extends QuotedBtcBalance {
  account: AccountAddresses;
  /* HACK -- Cat21: the coins the cat probe could not check, held back from
     `availableBalance`; while there are any, that balance is not the whole
     available amount. */
  unchecked: UncheckedUtxo[];
}

/* HACK -- Cat21: the account's BTC balance summed from its coins. The held-back
   bucket (`protected`, ADR-12: cat-bearing coins and coins the cat probe could
   not check) is already part of `unspendable` (`getUtxoTotals`), so each coin
   lowers `availableBalance` once. Both balance methods of the service use this
   one sum. */
export function sumAccountBtcBalance(utxos: UtxoTotals): BtcBalance {
  return createBtcBalance(
    createMoney(sumUtxoValues(utxos.confirmed), 'BTC'),
    createMoney(sumUtxoValues(utxos.inbound), 'BTC'),
    createMoney(sumUtxoValues(utxos.outbound), 'BTC'),
    createMoney(sumUtxoValues(utxos.dust), 'BTC'),
    createMoney(sumUtxoValues(utxos.unspendable), 'BTC')
  );
}

/* HACK -- Cat21: every bucket of a BTC balance at the given price. */
export function quoteBtcBalance(btc: BtcBalance, btcMarketData: MarketData): BtcBalance {
  return createBtcBalance(
    baseCurrencyAmountInQuote(btc.totalBalance, btcMarketData),
    baseCurrencyAmountInQuote(btc.inboundBalance, btcMarketData),
    baseCurrencyAmountInQuote(btc.outboundBalance, btcMarketData),
    baseCurrencyAmountInQuote(btc.dustBalance, btcMarketData),
    baseCurrencyAmountInQuote(btc.unspendableBalance, btcMarketData)
  );
}

/* HACK -- Cat21: the account's BTC balance with no price read, and the coins
   the cat probe could not check: while there are any, the available amount
   is not known. */
export interface BtcAccountBalanceWithoutQuote {
  btc: BtcBalance;
  unchecked: UncheckedUtxo[];
}

const btcAssetZeroBalance = createBtcBalance(createMoney(0, 'BTC'));

@injectable()
export class BtcBalancesService {
  constructor(
    @inject(Types.SettingsService) private readonly settingsService: SettingsService,
    private readonly utxosService: UtxosService,
    private readonly marketDataService: MarketDataService
  ) {}
  /**
   * Gets cumulative BTC balance of requested Bitcoin accounts list, denominated in both BTC and quote currency.
   */
  public async getBtcAggregateBalance(
    balanceRequests: AccountRequest[],
    signal?: AbortSignal
  ): Promise<QuotedBtcBalance> {
    const accountBalances = await Promise.all(
      balanceRequests.map(req => this.getBtcAccountBalance(req, signal))
    );

    const cumulativeBtcBalance =
      accountBalances.length > 0
        ? aggregateBtcBalances(accountBalances.map(r => r.btc))
        : btcAssetZeroBalance;

    const cumulativeQuoteBalance =
      accountBalances.length > 0
        ? aggregateBtcBalances(accountBalances.map(r => r.quote))
        : createBtcBalance(createMoney(0, this.settingsService.getSettings().quoteCurrency));

    return {
      btc: cumulativeBtcBalance,
      quote: cumulativeQuoteBalance,
    };
  }

  /**
   * Gets BTC balance for given account, denominated in both BTC and quote currency.
   *
   * Balance reflects combined balance of all taproot (m/86') and segwit (m/84') addresses under provided account index.
   *
   * Per ADR-12, the cat-bearing UTXO bucket (`utxos.protected`) is folded into
   * `unspendable` by `getUtxoTotals`, so cat-holding UTXOs reduce
   * `availableBalance` without needing a separate `protectedBalance` slot on
   * `BtcBalance`.
   */
  /* HACK -- Cat21: the BTC part comes from `sumAccountBtcBalance`, the one sum
     the BTC-only balance below uses too. Upstream:
  public async getBtcAccountBalance(
    request: AccountRequest,
    signal?: AbortSignal
  ): Promise<AccountQuotedBtcBalance> {
    const utxos = await this.utxosService.getAccountUtxos(request, signal);

    const totalBalance = createMoney(sumUtxoValues(utxos.confirmed), 'BTC');
    const inboundBalance = createMoney(sumUtxoValues(utxos.inbound), 'BTC');
    const outboundBalance = createMoney(sumUtxoValues(utxos.outbound), 'BTC');
    const dustBalance = createMoney(sumUtxoValues(utxos.dust), 'BTC');
    const unspendableBalance = createMoney(
      sumUtxoValues([...utxos.unspendable, ...utxos.protected]),
      'BTC'
    );

    const btcMarketData = await this.marketDataService.getMarketData(btcAsset, signal);

    return {
      account: request.account,
      btc: createBtcBalance(
        totalBalance,
        inboundBalance,
        outboundBalance,
        dustBalance,
        unspendableBalance
      ),
      quote: createBtcBalance(
        baseCurrencyAmountInQuote(totalBalance, btcMarketData),
        baseCurrencyAmountInQuote(inboundBalance, btcMarketData),
        baseCurrencyAmountInQuote(outboundBalance, btcMarketData),
        baseCurrencyAmountInQuote(dustBalance, btcMarketData),
        baseCurrencyAmountInQuote(unspendableBalance, btcMarketData)
      ),
    };
  }
  */
  public async getBtcAccountBalance(
    request: AccountRequest,
    signal?: AbortSignal
  ): Promise<AccountQuotedBtcBalance> {
    const utxos = await this.utxosService.getAccountUtxos(request, signal);
    const btc = sumAccountBtcBalance(utxos);

    const btcMarketData = await this.marketDataService.getMarketData(btcAsset, signal);

    return {
      account: request.account,
      unchecked: utxos.unchecked,
      btc,
      quote: quoteBtcBalance(btc, btcMarketData),
    };
  }

  /* HACK -- Cat21: the account's BTC balance alone, with no price read: the
     send limit stays known while the price service is down. The coins the
     cat probe could not check come with it, so a screen showing the
     available amount can say it is not known. */
  public async getBtcAccountBalanceWithoutQuote(
    request: AccountRequest,
    signal?: AbortSignal
  ): Promise<BtcAccountBalanceWithoutQuote> {
    const utxos = await this.utxosService.getAccountUtxos(request, signal);
    return { btc: sumAccountBtcBalance(utxos), unchecked: utxos.unchecked };
  }
}
