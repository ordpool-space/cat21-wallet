import { afterEach, describe, expect, it, vi } from 'vitest';

import { CAT21_LIMITS_PORT } from '@shared/cat21-limits-messages';
import { CAT21_SPEND_PORT } from '@shared/cat21-spend-messages';

import { listenForSessionDurationPort } from './session-duration-tracking';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A port from the extension's own action popup that connects and closes again. */
function connectAndClose(name: string) {
  const onConnect: ((port: unknown) => void)[] = [];
  vi.stubGlobal('chrome', {
    runtime: {
      onConnect: { addListener: (l: (port: unknown) => void) => onConnect.push(l) },
      getURL: () => 'chrome-extension://own/',
    },
  });
  const onSessionEnd = vi.fn();
  listenForSessionDurationPort({ onSessionEnd });
  const onDisconnect: (() => void)[] = [];
  const port = {
    name,
    sender: { origin: 'chrome-extension://own', url: 'chrome-extension://own/popup.html' },
    onDisconnect: { addListener: (l: () => void) => onDisconnect.push(l) },
  };
  onConnect.forEach(l => l(port));
  onDisconnect.forEach(l => l());
  return onSessionEnd;
}

describe('listenForSessionDurationPort', () => {
  it('ends a session for the session port of an extension page', () => {
    expect(connectAndClose('leather-session')).toHaveBeenCalledTimes(1);
  });

  it("counts no session for the popup's spend questions to the ledger", () => {
    expect(connectAndClose(CAT21_SPEND_PORT)).not.toHaveBeenCalled();
  });

  it('counts no session for a question about the spending limits', () => {
    expect(connectAndClose(CAT21_LIMITS_PORT)).not.toHaveBeenCalled();
  });
});
