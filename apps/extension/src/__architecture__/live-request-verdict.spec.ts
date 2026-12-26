import { type ResponsePeer, liveRequestVerdict } from '@tests/fixtures/live-request-verdict';

/** The browser fixture fails a test for every request that is not `local`. */
describe('a finished request of a browser test', () => {
  const remote = { address: '203.0.113.7' };

  it.each<[string, ResponsePeer, string]>([
    // The address of the server is not readable any more: the URL decides.
    ['http://localhost:3000/address/x/utxo', 'unreadable', 'local'],
    ['http://127.0.0.1:3000/address/x/utxo', 'unreadable', 'local'],
    ['http://[::1]:3000/address/x/utxo', 'unreadable', 'local'],
    ['https://api.example.com/tx', 'unreadable', 'unresolved'],
    ['https://localhost.example.com/tx', 'unreadable', 'unresolved'],
    ['https://example.com/localhost', 'unreadable', 'unresolved'],
    ['https://notlocalhost/tx', 'unreadable', 'unresolved'],
    ['https://127.0.0.1.example.com/tx', 'unreadable', 'unresolved'],
    ['http://127.0.0.2/tx', 'unreadable', 'unresolved'],
    // A readable address decides alone.
    ['http://localhost:3000/tx', remote, 'live'],
    ['https://api.example.com/tx', remote, 'live'],
    ['https://api.example.com/tx', { address: '127.0.0.1' }, 'local'],
    ['https://api.example.com/tx', { address: '::1' }, 'local'],
    ['https://api.example.com/tx', { address: '[::1]' }, 'local'],
    // A route answered, so nothing was sent.
    ['https://api.example.com/tx', 'none', 'local'],
  ])('%s with the server %o is %s', (url, peer, verdict) => {
    expect(liveRequestVerdict(new URL(url), peer)).toBe(verdict);
  });
});
