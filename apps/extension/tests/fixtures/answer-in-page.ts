import { type BrowserContext, expect } from '@playwright/test';
import { preciseFeesFixture } from 'ordpool-sdk/testing';

import { MEMPOOL_BASE_URL } from '@leather.io/constants';

import { requestReady } from './request-ready';

/** Where the wallet reads a testnet's fee rates, whatever API the network names. */
export const TESTNET_FEE_RATES_URL = `${MEMPOOL_BASE_URL}/testnet/api/v1/fees/precise`;

interface Answer {
  url: string;
  json: unknown;
  /** The name of the global function that hears of every answer. */
  reportTo: string;
}

/**
 * Answers a GET of exactly `url`, given as text; every other call goes out as
 * it came. Runs in the page, so it uses nothing from outside its own body.
 */
export function answerExactly({ url, json, reportTo }: Answer) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    if (input !== url || (init?.method ?? 'GET') !== 'GET') return realFetch(input, init);
    Reflect.get(globalThis, reportTo)();
    return Promise.resolve(Response.json(json));
  };
}

/**
 * Answers the read of a testnet's fee rates in the page that asks, with the
 * SDK's capture (its source and date stand there). The request does not leave
 * the page, so the browser asks nobody. The result waits for the first read.
 */
export async function answerTestnetFeeRates(context: BrowserContext) {
  let reads = 0;
  const reportTo = 'testnetFeeRatesRead';
  await context.exposeFunction(reportTo, () => {
    reads += 1;
  });
  await context.addInitScript(answerExactly, {
    url: TESTNET_FEE_RATES_URL,
    json: preciseFeesFixture(),
    reportTo,
  });
  return () => expect.poll(() => reads, requestReady).toBeGreaterThan(0);
}
