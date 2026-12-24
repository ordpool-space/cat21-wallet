/**
 * Bridges the wallet's redux-persist'd state shape to the
 * `BackgroundProbeState` the read-only NMH probes consume.
 *
 * `makeBackgroundProbeStateCache` calls this on every chrome.storage
 * change event for the redux-persist root key. The input is whatever
 * the wallet wrote there: an object mapping slice names to the slice
 * objects (`redux-persist.ts` stores without serialising). This module
 * pulls out the fields we surface to agents:
 *
 *   - `network`            → 'mainnet' | 'testnet'
 *   - `bitcoinNetwork`     → the active configuration's Bitcoin network
 *   - `networkConfiguration` → the active network configuration
 *   - `accountId`          → `<fingerprint>:<accountIndex>`
 *   - `activeAccountAddress` → native-segwit address at index 0
 *   - `agentModeEnabled`   → `policies[accountId].enabled` flag
 *
 * **Fails closed.** Every step is defensive: any missing slice,
 * malformed slice, unexpected shape, etc. returns `DEFAULT_STATE`
 * rather than throwing. The probes catch their own errors too,
 * but pushing the failure mode into "return defaults" here means
 * a slice-shape drift surfaces as "agent thinks the wallet is
 * empty / agent-disabled" instead of "probes silently throw and
 * the agent sees a typed error". Empty-but-defined is the safer
 * failure mode.
 *
 * **Schema source of truth.**
 *   - `network`: `WalletDefaultNetworkConfigurationIds.mainnet` etc.
 *     from `packages/models/src/network/network.model.ts`. Only
 *     'mainnet' maps to 'mainnet'; every other id (testnet,
 *     testnet4, signet, sbtcTestnet, sbtcDevenv, devnet, regtest)
 *     normalises to 'testnet' for the agent-facing label.
 *   - `accountId`: format `<fingerprint>:<accountIndex>` matches
 *     `accountIdToSliceKey` in
 *     `apps/extension/src/app/store/agent-policy/agent-policy.hooks.ts`.
 *     Same string the agent-policy slice keys policies on.
 *   - `agentModeEnabled`: `agentPolicy.policies[accountId].enabled`
 *     from
 *     `apps/extension/src/app/store/agent-policy/agent-policy.slice.ts`.
 *     It decides nothing: whether agent mode is on says `agent-limits.ts`.
 *   - `activeAccountAddress`: native-segwit address at index 0 for
 *     the active account. Currently NOT picked from the slice: the
 *     wallet's native-segwit address derivation runs in popup-tied
 *     React hooks (`useNativeSegwitAccountIndexAddressIndexZero`),
 *     not in persisted state. The cutover commit either:
 *       (a) caches the address into a new persisted slice the
 *           popup updates on account switch, or
 *       (b) leaves this `undefined` so `list_cats` returns the
 *           empty array until the popup pushes the address.
 *     For now: return undefined. The probe's boot-race-friendly
 *     contract handles this without surfacing an error to the
 *     agent.
 *
 * **Why a defensive decoder instead of a strict one.** The whole
 * chrome.storage envelope is what the wallet wrote. A schema
 * regression in any of the picked slices would otherwise cascade
 * into the agent surface. Returning DEFAULT_STATE on any mismatch
 * keeps the agent's view of the wallet honest: "I can't see your
 * cats right now" rather than "your wallet broke in a way that
 * looks like 'you have no cats'".
 */
import {
  type BitcoinNetwork,
  type NetworkConfiguration,
  defaultCurrentNetwork,
  defaultNetworksKeyedById,
} from '@leather.io/models';

import { readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';

import type { PersistedNetworkConfiguration } from '@app/store/networks/networks.slice';
import { transformNetworkStateToMultichainStucture } from '@app/store/networks/networks.utils';

interface BackgroundProbeState {
  network: 'mainnet' | 'testnet';
  /**
   * The Bitcoin network of the active network configuration, as the
   * extension names it in its `hello` to the native host; `null` while it
   * cannot be read.
   */
  bitcoinNetwork: BitcoinNetwork | null;
  /** The active network configuration, resolved as the popup's `selectCurrentNetwork` does. */
  networkConfiguration: NetworkConfiguration;
  accountId: string;
  activeAccountAddress: string | undefined;
  agentModeEnabled: boolean;
}

const DEFAULT_STATE: BackgroundProbeState = {
  network: 'mainnet',
  bitcoinNetwork: null,
  networkConfiguration: defaultCurrentNetwork,
  accountId: '',
  activeAccountAddress: undefined,
  agentModeEnabled: false,
};

/**
 * Decode the redux-persist root payload. `raw` is whatever
 * `chrome.storage.local.get('persist:root')` returned: an object with one
 * entry per slice, each entry the slice object itself (`redux-persist.ts`
 * stores without serialising, `serialize: false`). A missing or malformed
 * root or slice falls back to the defaults.
 */
export function decodeWalletProbeState(raw: unknown): BackgroundProbeState {
  if (!isRecord(raw)) return DEFAULT_STATE;

  const network = decodeNetwork(raw.networks);
  const { configuration, known } = decodeNetworkConfiguration(raw.networks);
  const { accountId, agentModeEnabled } = decodeAccountAndAgentMode(raw);

  return {
    network,
    bitcoinNetwork: known ? configuration.chain.bitcoin.bitcoinNetwork : null,
    networkConfiguration: configuration,
    accountId,
    activeAccountAddress: undefined,
    agentModeEnabled,
  };
}

/**
 * `outer.networks` is the networks slice: an EntityAdapter state plus
 * `currentNetworkId`. We only need `currentNetworkId`; the inverse
 * 'mainnet' check is enough to collapse the eight-network enum into our
 * binary label.
 */
function decodeNetwork(value: unknown): 'mainnet' | 'testnet' {
  const slice = sliceOf(value);
  if (!isRecord(slice)) return DEFAULT_STATE.network;
  const id = slice.currentNetworkId;
  // currentNetworkId missing / undefined → default to mainnet (the
  // wallet's install-time default). Only a present-and-non-mainnet
  // id collapses to 'testnet'.
  if (id == null) return DEFAULT_STATE.network;
  return id === 'mainnet' ? 'mainnet' : 'testnet';
}

/**
 * The active network configuration, resolved as the popup's
 * `selectCurrentNetwork` does, minus its app-requested override (a network a
 * popup window's URL asks for, which the service worker cannot see): the
 * built-in networks, overlaid with the ones the user added (stored flat,
 * `PersistedNetworkConfiguration`, and turned into the multichain shape by the
 * popup's own `transformNetworkStateToMultichainStucture`), looked up by
 * `currentNetworkId`. The regtest harness, for one, runs on the built-in
 * `sbtcDevenv` id, whose Bitcoin network is `regtest`.
 *
 * `known` is false when that lookup finds nothing (an unknown id, or
 * an added network stored without the fields below). The configuration is then
 * the install default, mainnet, as the popup falls back to, but the Bitcoin
 * network counts as unknown: the extension announces none rather than a
 * network it is not sure of.
 */
function decodeNetworkConfiguration(value: unknown): {
  configuration: NetworkConfiguration;
  known: boolean;
} {
  const unknown = { configuration: defaultCurrentNetwork, known: false };
  const slice = sliceOf(value);
  if (!isRecord(slice)) return unknown;
  const id = slice.currentNetworkId;
  // A slice without an id is the install state: the networks slice starts on mainnet.
  if (id === undefined) return { configuration: defaultCurrentNetwork, known: true };
  if (typeof id !== 'string') return unknown;
  const configuration = networkIn(slice, id);
  return configuration ? { configuration, known: true } : unknown;
}

/** The network the stored root knows by this id, built-in or added; undefined for none. */
export function storedNetworkOf(root: unknown, id: string): NetworkConfiguration | undefined {
  const slice = isRecord(root) ? sliceOf(root.networks) : undefined;
  return networkIn(slice ?? {}, id);
}

function networkIn(slice: Record<string, unknown>, id: string): NetworkConfiguration | undefined {
  const added: Record<string, PersistedNetworkConfiguration> = {};
  if (isRecord(slice.entities)) {
    for (const [key, entity] of Object.entries(slice.entities)) {
      if (isPersistedNetwork(entity)) added[key] = entity;
    }
  }
  const networks: Record<string, NetworkConfiguration> = {
    ...defaultNetworksKeyedById,
    ...transformNetworkStateToMultichainStucture(added),
  };
  // Own keys only: an id such as `constructor` must not reach the prototype.
  return Object.hasOwn(networks, id) ? networks[id] : undefined;
}

/**
 * An added network the decoder reads: stricter than the popup, which hands
 * every stored entity to the transform. One without these fields is skipped,
 * so its network counts as unknown instead of being guessed.
 */
function isPersistedNetwork(value: unknown): value is PersistedNetworkConfiguration {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string' &&
    typeof value.url === 'string' &&
    typeof value.chainId === 'number'
  );
}

/**
 * Read the active fingerprint + accountIndex from the persisted
 * `active` slice and look up `agentPolicy.policies[<accountId>].enabled`.
 * The accountId format is `${fingerprint}:${accountIndex}`, which
 * matches `accountIdToSliceKey` so the popup-side selectors and
 * the background-side probes share one identity.
 *
 * Every step fails closed: missing slice / malformed slice /
 * shape drift returns the boot-race-friendly defaults.
 */
function decodeAccountAndAgentMode(outer: Record<string, unknown>): {
  accountId: string;
  agentModeEnabled: boolean;
} {
  const accountId = decodeActiveAccountId(outer.active);
  if (accountId === DEFAULT_STATE.accountId) {
    return { accountId, agentModeEnabled: false };
  }

  const agentPolicySlice = sliceOf(outer.agentPolicy);
  if (!isRecord(agentPolicySlice)) {
    return { accountId, agentModeEnabled: false };
  }
  const policies = agentPolicySlice.policies;
  if (!isRecord(policies)) {
    return { accountId, agentModeEnabled: false };
  }
  const policy = policies[accountId];
  if (!isRecord(policy)) {
    return { accountId, agentModeEnabled: false };
  }
  return { accountId, agentModeEnabled: readStoredAgentPolicy(policy)?.enabled === true };
}

/**
 * `outer.active` is the `active` slice. Its shape
 * is `{ account: { fingerprint, accountIndex } | null }`. Returns
 * the default sentinel for a missing slice / null account / malformed
 * fingerprint, so downstream lookups miss safely instead of crashing.
 */
function decodeActiveAccountId(value: unknown): string {
  const slice = sliceOf(value);
  if (!isRecord(slice)) return DEFAULT_STATE.accountId;
  const account = slice.account;
  if (!isRecord(account)) return DEFAULT_STATE.accountId;
  const { fingerprint, accountIndex } = account;
  if (typeof fingerprint !== 'string' || fingerprint.length === 0) {
    return DEFAULT_STATE.accountId;
  }
  if (typeof accountIndex !== 'number' || !Number.isInteger(accountIndex) || accountIndex < 0) {
    return DEFAULT_STATE.accountId;
  }
  return `${fingerprint}:${accountIndex}`;
}

function sliceOf(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
