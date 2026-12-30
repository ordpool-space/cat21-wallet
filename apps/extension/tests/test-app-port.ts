/** The port in the address the specs open the test app at. */
export const TEST_APP_ADDRESS_PORT = 3000;

/**
 * The port the test app listens on: `TEST_APP_PORT`, so that several runs share
 * one machine, or the one in its address.
 */
export function readTestAppPort(value: string | undefined): number {
  if (!value) return TEST_APP_ADDRESS_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`TEST_APP_PORT is not a port: ${value}`);
  return port;
}
