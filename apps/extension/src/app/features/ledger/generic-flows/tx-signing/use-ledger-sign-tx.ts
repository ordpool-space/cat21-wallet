import { useState } from 'react';

import BitcoinApp from 'ledger-bitcoin';

import type { SupportedBlockchains } from '@leather.io/models';
import { delay, isError } from '@leather.io/utils';

import { logger } from '@shared/logger';

import { useLedgerNavigate } from '../../hooks/use-ledger-navigate';
import { BitcoinAppVersion } from '../../utils/bitcoin-ledger-utils';
import {
  LedgerConnectionErrors,
  checkLockedDeviceError,
  useLedgerResponseState,
} from '../../utils/generic-ledger-utils';

/* HACK -- Cat21: a Ledger signs bitcoin transactions only. */

interface UseLedgerSignTxArgs {
  chain: SupportedBlockchains;
  isAppOpen({ name }: { name: string }): boolean;
  getAppVersion(app: BitcoinApp): Promise<BitcoinAppVersion>;
  connectApp(): Promise<BitcoinApp>;
  onSuccess?(): void;
  signTransactionWithDevice(app: BitcoinApp): Promise<void>;
}

export function useLedgerSignTx({
  chain,
  isAppOpen,
  getAppVersion,
  connectApp,
  onSuccess,
  signTransactionWithDevice,
}: UseLedgerSignTxArgs) {
  const [outdatedAppVersionWarning, setAppVersionOutdatedWarning] = useState(false);
  const [latestDeviceResponse, setLatestDeviceResponse] = useLedgerResponseState();
  const [awaitingDeviceConnection, setAwaitingDeviceConnection] = useState(false);
  const ledgerNavigate = useLedgerNavigate();
  async function checkCorrectAppIsOpenWithFailState(app: BitcoinApp) {
    // Show checking version page immediately
    void ledgerNavigate.toCheckingAppVersion();
    await delay(500);

    const response = await getAppVersion(app);
    if (!isAppOpen({ name: response.name })) {
      setAwaitingDeviceConnection(false);
      throw new Error(LedgerConnectionErrors.AppNotOpen);
    }
  }

  async function signTransactionImpl() {
    let app;
    try {
      setLatestDeviceResponse({ deviceLocked: false } as any);
      setAwaitingDeviceConnection(true);
      app = await connectApp();
      await checkCorrectAppIsOpenWithFailState(app);
      setAwaitingDeviceConnection(false);
      void ledgerNavigate.toConnectionSuccessStep(chain);
      await delay(1250);
      await signTransactionWithDevice(app);
      onSuccess?.();
    } catch (e) {
      setAwaitingDeviceConnection(false);
      if (isError(e) && checkLockedDeviceError(e)) {
        setLatestDeviceResponse({ deviceLocked: true } as any);
        return;
      }

      return ledgerNavigate.toErrorStep(chain);
    } finally {
      try {
        await app?.transport.close();
      } catch {
        logger.warn('Failed to close transport connection to Ledger device');
      }
    }
  }

  return {
    signTransaction: signTransactionImpl,
    outdatedAppVersionWarning,
    setAppVersionOutdatedWarning,
    latestDeviceResponse,
    setLatestDeviceResponse,
    awaitingDeviceConnection,
    setAwaitingDeviceConnection,
  };
}
