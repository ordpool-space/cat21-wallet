import PQueue from 'p-queue';

import { RateLimiterQueueOptions } from './rate-limiter.service';

const leatherApiLimiterSettings: RateLimiterQueueOptions = {
  interval: 1000,
  intervalCap: 20,
  timeout: 60000,
};

export const leatherApiLimiter: PQueue = new PQueue({
  ...leatherApiLimiterSettings,
});

const leatherPriorityLevels = {
  LOW: 1,
  MEDIUM: 5,
  HIGH: 10,
};

/* HACK -- Cat21: priorities only for the Leather API calls the Stacks and SIP-10
   code still names. */
export const leatherApiPriorities = {
  nativeTokenPriceMap: leatherPriorityLevels.HIGH,
  nativeTokenDescription: leatherPriorityLevels.MEDIUM,
  sip10PriceMap: leatherPriorityLevels.HIGH,
  sip10TokenMap: leatherPriorityLevels.MEDIUM,
  sip10Token: leatherPriorityLevels.MEDIUM,
  sip10TokenDescription: leatherPriorityLevels.MEDIUM,
  bitflowPoolsMap: leatherPriorityLevels.MEDIUM,
  nativeAnalyticsMap: leatherPriorityLevels.MEDIUM,
  nativeDistribution: leatherPriorityLevels.MEDIUM,
  sip10AnalyticsMap: leatherPriorityLevels.MEDIUM,
  sip10Distribution: leatherPriorityLevels.MEDIUM,
  protocols: leatherPriorityLevels.MEDIUM,
  protocolContracts: leatherPriorityLevels.LOW,
};
