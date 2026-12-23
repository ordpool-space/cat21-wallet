/**
 * Stacks is switched off in the CAT-21 wallet: no Stacks balance, action or
 * link is shown, and no caller asks for one. The account addresses and the
 * activity list hold no Stacks address, the BNS name and sBTC-deposit queries
 * are disabled, the restore lookup is BTC-only, and the Stacks rows, buttons
 * and links of the rendered screens (home tokens, Receive, empty collectibles,
 * the error support link) are gated on `stacksSwitchedOff`. The places are
 * marked `HACK -- Cat21: Stacks off in cat21-wallet`.
 *
 * The guard around every query (`server-guard.ts`) lets the wallet ask only the
 * servers in its table (`walletServers`).
 */
export const stacksSwitchedOff = true;
