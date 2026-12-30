import { getAddressScanService } from '@leather.io/services';

/**
 * Makes the next address scan of every account a full gap scan instead of a
 * refresh of the known addresses: on unlock, on an account switch and on
 * "Try again" (`AddressScanService.forgetFrontiers`).
 */
export function forgetAddressScanFrontiers(): void {
  getAddressScanService().forgetFrontiers();
}
