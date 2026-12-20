import { injectable } from 'inversify';

import { Money } from '@leather.io/models';
import { isDefined, sumMoney } from '@leather.io/utils';

import { AccountRequest } from '../types';
import { BtcBalancesService } from './btc-balances.service';
import { Sip10BalancesService } from './sip10-balances.service';
import { StxBalancesService } from './stx-balances.service';

/* HACK -- Cat21: the account's available balance, or why it is not known. A
   coin the cat probe could not check is held back from spending; the amount
   without it would read as the whole available balance, so the balance is
   unknown while such a coin exists, with how many and why. */
export type AccountAvailableBalance =
  | { state: 'known'; value: Money }
  | { state: 'unchecked'; uncheckedCount: number; causes: string[] };

@injectable()
export class AccountBalancesService {
  constructor(
    private readonly btcBalancesService: BtcBalancesService,
    private readonly stxBalancesService: StxBalancesService,
    private readonly sip10BalancesService: Sip10BalancesService
  ) {}

  public async getAvailableBalance(request: AccountRequest, signal?: AbortSignal): Promise<Money> {
    const [btcBalance, stxBalance, sip10Balance] = await Promise.all([
      this.btcBalancesService.getBtcAccountBalance(request, signal),
      this.stxBalancesService.getStxAccountBalance(request, signal),
      this.sip10BalancesService.getSip10AccountBalance(request, signal),
    ]);
    const accountBalance = sumMoney(
      [
        btcBalance.quote.availableBalance,
        stxBalance.quote.availableBalance,
        sip10Balance.quote.availableBalance,
      ].filter(isDefined)
    );
    return accountBalance;
  }

  public async getTotalBalance(request: AccountRequest, signal?: AbortSignal): Promise<Money> {
    const [btcBalance, stxBalance, sip10Balance] = await Promise.all([
      this.btcBalancesService.getBtcAccountBalance(request, signal),
      this.stxBalancesService.getStxAccountBalance(request, signal),
      this.sip10BalancesService.getSip10AccountBalance(request, signal),
    ]);
    const accountBalance = sumMoney(
      [
        btcBalance.quote.totalBalance,
        stxBalance.quote.totalBalance,
        sip10Balance.quote.totalBalance,
      ].filter(isDefined)
    );
    return accountBalance;
  }

  public async getUnlockedBalance(request: AccountRequest, signal?: AbortSignal): Promise<Money> {
    const [btcBalance, stxBalance, sip10Balance] = await Promise.all([
      this.btcBalancesService.getBtcAccountBalance(request, signal),
      this.stxBalancesService.getStxAccountBalance(request, signal),
      this.sip10BalancesService.getSip10AccountBalance(request, signal),
    ]);
    const accountBalance = sumMoney(
      [
        btcBalance.quote.availableBalance,
        stxBalance.quote.availableUnlockedBalance,
        sip10Balance.quote.availableBalance,
      ].filter(isDefined)
    );
    return accountBalance;
  }
}
