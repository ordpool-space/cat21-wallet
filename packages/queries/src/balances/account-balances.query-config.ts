import type { QueryFunctionContext, UseQueryOptions } from '@tanstack/react-query';

import type { Money } from '@leather.io/models';
/* HACK -- Cat21: also the available balance's states. Upstream:
import {
  type AccountRequest,
  type UserSettings,
  getAccountBalancesService,
} from '@leather.io/services';
*/
import {
  type AccountAvailableBalance,
  type AccountRequest,
  type UserSettings,
  getAccountBalancesService,
} from '@leather.io/services';

import { createServiceQueryKey } from '../shared/query-key.factory';
import { balanceQueryOptions } from '../shared/query-options';

export function createAccountTotalBalanceQueryKey(request: AccountRequest, settings: UserSettings) {
  return createServiceQueryKey('account-balances-service--get-total-balance', [request], settings);
}
export function createAccountTotalBalanceQueryConfig(
  request: AccountRequest,
  settings: UserSettings
) {
  return {
    queryKey: createAccountTotalBalanceQueryKey(request, settings),
    queryFn: ({ signal }: QueryFunctionContext) =>
      getAccountBalancesService().getTotalBalance(request, signal),
    ...balanceQueryOptions,
  } satisfies UseQueryOptions<Money, Error>;
}

export function createAccountAvailableBalanceQueryKey(
  request: AccountRequest,
  settings: UserSettings
) {
  return createServiceQueryKey(
    'account-balances-service--get-available-balance',
    [request],
    settings
  );
}
export function createAccountAvailableBalanceQueryConfig(
  request: AccountRequest,
  settings: UserSettings
) {
  return {
    queryKey: createAccountAvailableBalanceQueryKey(request, settings),
    queryFn: ({ signal }: QueryFunctionContext) =>
      getAccountBalancesService().getAvailableBalance(request, signal),
    ...balanceQueryOptions,
    /* HACK -- Cat21: the available balance or why it is unknown. Upstream:
  } satisfies UseQueryOptions<Money, Error>;
    */
  } satisfies UseQueryOptions<AccountAvailableBalance, Error>;
}

export function createAccountUnlockedBalanceQueryKey(
  request: AccountRequest,
  settings: UserSettings
) {
  return createServiceQueryKey(
    'account-balances-service--get-unlocked-balance',
    [request],
    settings
  );
}
export function createAccountUnlockedBalanceQueryConfig(
  request: AccountRequest,
  settings: UserSettings
) {
  return {
    queryKey: createAccountUnlockedBalanceQueryKey(request, settings),
    queryFn: ({ signal }: QueryFunctionContext) =>
      getAccountBalancesService().getUnlockedBalance(request, signal),
    ...balanceQueryOptions,
  } satisfies UseQueryOptions<Money, Error>;
}
