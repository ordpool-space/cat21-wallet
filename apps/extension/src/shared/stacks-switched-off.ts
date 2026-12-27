/**
 * Stacks is switched off in the CAT-21 wallet: the wallet makes no request to
 * Hiro, BNS v2, Gamma, ALEX or Leather's Sanity CMS, and shows no Stacks balance,
 * action or link a user could follow there. Leather's API is off the same way:
 * the wallet reads its coins and history from the network's own Esplora API,
 * address by address, and sends no descriptor to anyone.
 *
 * At the source, marked `HACK -- Cat21: Stacks off in cat21-wallet`: no Stacks
 * address in the account addresses or the activity list, the BNS name and
 * sBTC-deposit queries disabled, the restore lookup BTC-only, and the Stacks
 * rows, buttons and links of the rendered screens (home tokens, Receive, empty
 * collectibles, the error support link) gated on `stacksSwitchedOff`. So the
 * screens stay deterministic and no Stacks number is shown.
 *
 * What the upstream Stacks code in the bundle would still ask, `server-guard.ts`
 * and the policy of the extension refuse: none of these servers is on the
 * wallet's list.
 */

/** The central switch the rendered Stacks surfaces are gated on. */
export const stacksSwitchedOff = true;
