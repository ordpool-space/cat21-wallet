import { describe, it } from 'vitest';

/**
 * The e2e lanes write a Chrome net log per browser context and the SDK's
 * check-net-log.mjs fails the run on any host outside the versioned list
 * (tests/net-log-allowed-hosts.txt).
 */
describe('the net-log gate of the e2e lanes', () => {
  it.todo('a planted foreign host makes the checker fail against the versioned hosts file');
  it.todo('the same log passes once every host it tried is listed');
  it.todo('every listed host carries a comment that names why and its caller (file:line)');
  it.todo('both e2e workflows set the net-log directory, upload it and run the checker with the hosts file');
});
