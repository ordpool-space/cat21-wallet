import { useEffect, useRef } from 'react';

import isEqual from 'lodash.isequal';

import { InternalMethods } from '@shared/message-types';
import { sendMessage } from '@shared/messages';
// HACK -- Cat21: see their use below.
import { ownWalletId } from '@shared/storage/wallet-of-window';

import { isRequestWindow } from '@app/common/request-window';
import { useMonitorableAddresses } from '@app/features/address-monitor/use-monitorable-addresses';
import { useIsNotificationsEnabled } from '@app/store/settings/settings.selectors';
import type { MonitoredAddress } from '@background/monitors/address-monitor';

export function useSyncAddressMonitor() {
  const isNotificationsEnabled = useIsNotificationsEnabled();
  const addresses = useMonitorableAddresses();
  const prevAddresses = useRef<MonitoredAddress[]>([]);

  useEffect(() => {
    const monitorableAddresses = isNotificationsEnabled ? addresses : [];
    // HACK -- Cat21: an old window has no wallet to name, so nothing is watched for it.
    const walletId = ownWalletId();
    if (walletId === undefined) return;
    if (monitorableAddresses && !isEqual(monitorableAddresses, prevAddresses.current)) {
      prevAddresses.current = monitorableAddresses;
      /* HACK -- Cat21: the network of a request window is the one the request names, and nobody
         has approved it. So whom the monitor follows, only a page of the wallet itself says;
         that notifications are turned off names no address and is told from here too. */
      if (isRequestWindow() && isNotificationsEnabled) return;
      void sendMessage({
        method: InternalMethods.AddressMonitorUpdated,
        /* HACK -- Cat21: names the wallet they belong to. Upstream:
        payload: {
          addresses: monitorableAddresses,
        },
        */
        payload: { addresses: monitorableAddresses, walletId },
      });
    }
  }, [addresses, isNotificationsEnabled]);
}
