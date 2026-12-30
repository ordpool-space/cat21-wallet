import { useEffect, useState } from 'react';

import { secondsInMs } from '@leather.io/utils';

import { useCurrentFeeRates } from '@app/query/bitcoin/fees/current-fee-rates';

import type { FastestRate } from '../psbt-signing.types';

/** How long the dialog waits for a present rate, each time it has none. */
const maxWait = secondsInMs(10);

interface FastestFeeRate {
  /** The present one, else the last one known, or `null` without any. */
  rate: FastestRate | null;
  isReading: boolean;
}

/** The rate of a fast confirmation. Confirm waits for the present one, but not without an end. */
export function useFastestFeeRate({ enabled }: { enabled: boolean }): FastestFeeRate {
  const { rates, lastRates, isLoading } = useCurrentFeeRates({ enabled });
  const isPresent = rates !== undefined;
  const [isWaitOver, setIsWaitOver] = useState(false);
  useEffect(() => {
    if (!enabled || isPresent) return;
    const timer = setTimeout(() => setIsWaitOver(true), maxWait);
    return () => {
      clearTimeout(timer);
      setIsWaitOver(false);
    };
  }, [enabled, isPresent]);
  const satsPerVbyte = (rates ?? lastRates)?.high.rate ?? 0;
  return {
    rate: enabled && satsPerVbyte > 0 ? { satsPerVbyte, isPresent } : null,
    isReading: isLoading && !isWaitOver,
  };
}
