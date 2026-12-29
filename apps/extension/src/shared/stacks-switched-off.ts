/**
 * Stacks is switched off in the CAT-21 wallet: the wallet makes no request to
 * Hiro, BNS v2, Gamma, ALEX or Leather's Sanity CMS, and shows no Stacks balance,
 * action or link a user could follow there. Leather's API is off the same way:
 * the wallet reads its coins and history from the network's own Esplora API,
 * address by address, and sends no descriptor to anyone.
 *
 * At the source, marked `HACK -- Cat21: Stacks off in cat21-wallet`: no Stacks
 * address in the account addresses, the restore lookup BTC-only, and the Stacks
 * card of the empty collectibles gated on `stacksSwitchedOff`. An account is
 * named by its index alone. So the screens stay deterministic and no Stacks
 * number is shown.
 *
 * What the upstream Stacks code in the bundle would still ask, `server-guard.ts`
 * and the policy of the extension refuse: none of these servers is on the
 * wallet's list.
 */

/** The central switch the Stacks code that is still there is gated on. */
export const stacksSwitchedOff = true;
