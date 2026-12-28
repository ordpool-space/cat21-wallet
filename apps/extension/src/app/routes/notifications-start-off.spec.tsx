// @vitest-environment jsdom
/**
 * @test-kind integration
 * Real:   the app as `app/index.tsx` starts it, the pages that make and restore a wallet, the
 *         switch in the settings, the store with redux-persist
 * Faked:  chrome, the network (it records and refuses), argon2
 * Proves: the service worker hears no address to watch until a person turns notifications on,
 *         and a stored wallet keeps what was chosen in it
 * Not covered: what the service worker does with the addresses (transaction-monitor.spec.ts)
 */
import { describe, it } from 'vitest';

describe('notifications of a wallet that was just stored', () => {
  it.todo('are off in a new one: no address to watch until the switch is turned on');
  it.todo('are off in a restored one: no address to watch until the switch is turned on');
  it.todo('are off in one restored in place of a wallet that had them on');
});

describe('notifications of a stored wallet', () => {
  it.todo('stay on: its addresses are watched');
  it.todo('stay off: no address is watched');
  it.todo('are off when the stored settings do not say');
  it.todo('are off when no settings are stored');
  it.todo('stay on when its own Secret Key is restored over it');
});
