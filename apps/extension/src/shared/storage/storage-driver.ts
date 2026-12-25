/* HACK -- Cat21: a window stores its state only beside the wallet that is stored, see
   `wallet-of-window.ts`. Upstream:
const driverMap = new WeakMap();
const runtimeMap = new WeakMap();

class ExtensionStorage {
  constructor(driver: any, runtime: any) {
    driverMap.set(this, driver);
    runtimeMap.set(this, runtime);
  }

  getDriver(): chrome.storage.StorageArea {
    return driverMap.get(this);
  }

  hasError() {
    return !!this.getError();
  }

  getError(): string | undefined {
    return runtimeMap.get(this).lastError;
  }

  setItem(key: string, item: any) {
    return new Promise((resolve, reject) => {
      this.getDriver().set({ [key]: item }, () => {
        if (this.hasError()) {
          return reject(this.getError() as unknown as Error);
        }
        return resolve(true);
      });
    });
  }

  getItem(key: string) {
    return new Promise((resolve, reject) => {
      this.getDriver().get(key, (response: any) => {
        if (this.hasError()) {
          return reject(this.getError() as unknown as Error);
        }
        return resolve(response[key]);
      });
    });
  }

  removeItem(key: string): Promise<any> {
    return new Promise((resolve, reject) => {
      this.getDriver().remove(key, () => {
        if (this.hasError()) {
          return reject(this.getError() as unknown as Error);
        }
        return resolve(true);
      });
    });
  }
}
export const storage = new ExtensionStorage(chrome.storage.local, chrome.runtime);
*/
import { logger } from '@shared/logger';

import { readOwnState, writeOwnState } from './wallet-of-window';

let isLastWriteStored = true;

/** Whether the storage took the last state this window wrote. */
export function wasLastStateStored() {
  return isLastWriteStored;
}

/** What redux-persist reads and stores the state with. It says nothing of a refused write. */
export const storage = {
  getItem: (_key: string) => readOwnState(),
  async setItem(_key: string, state: Record<string, unknown>) {
    try {
      // redux-persist puts the next slices into the same object while the write waits. The
      // slices themselves are never changed, so a copy of the outer object is enough.
      await writeOwnState({ ...state });
      isLastWriteStored = true;
    } catch (error) {
      isLastWriteStored = false;
      logger.error('The state of this window was not stored', { error: String(error) });
      throw error;
    }
  },
  removeItem: (_key: string) => Promise.reject(new Error('The wallet goes only by its removal')),
};
