import { useEffect, useState } from 'react';

import { secondsInMs } from '@leather.io/utils';

import { useCurrentFeeRates } from '@app/query/bitcoin/fees/current-fee-rates';

/** How long the dialog waits for the first rates. */
const maxWait = secondsInMs(10);

interface FastestFeeRate {
  /** In sat/vB, or `null` while no present one is known. */
  rate: number | null;
  isReading: boolean;
}

/** The present rate of a fast confirmation. Confirm waits for it, but not without an end. */
export function useFastestFeeRate({ enabled }: { enabled: boolean }): FastestFeeRate {
  const { rates, isLoading } = useCurrentFeeRates({ enabled });
  const [isWaitOver, setIsWaitOver] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => setIsWaitOver(true), maxWait);
    return () => {
      clearTimeout(timer);
      setIsWaitOver(false);
    };
  }, [enabled]);
  const rate = enabled && rates && rates.high.rate > 0 ? rates.high.rate : null;
  return { rate, isReading: isLoading && !isWaitOver };
}
