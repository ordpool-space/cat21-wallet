/**
 * The agent's read tools (`wallet_status`, `list_cats`, `fee_rates`,
 * `cat21_ord_status`), answered in the service worker for the NMH port
 * (`attachNativeHostToPopupRelay` routes only NMH probes here). Every answer is
 * read when the call comes, from the stored wallet state, the spend ledger,
 * the same services the popup reads through (the UTXO service with its cat
 * protection, the fee rates) and cat21-ord; nothing is cached.
 *
 * Written for a small model: every `wallet_status` says in `next` what to do
 * next, and a refusal names its fix. Public values only: addresses, balances,
 * cats, limits; key access derives the addresses and nothing private leaves.
 * A locked wallet reports what it can without the keys (network, agent mode,
 * limits) and says to unlock it.
 */
import type { AgentPolicy, CoreFundingUtxo } from 'ordpool-sdk/core';

import type { Cat21OrdApiClient } from '@leather.io/services';

import type { AccountPublic, ExpectedAccount } from './background-signer';
import { storedAgentAccount } from './decode-agent-policy';
import { decodeWalletProbeState } from './decode-wallet-probe-state';

/** `wallet_status`: what the agent needs before it acts. */
interface WalletStatusAnswer {
  connected: true;
  unlocked: boolean;
  /** The Bitcoin network of the active configuration (regtest included), null while unknown. */
  network: string | null;
  agentMode: 'active' | 'off';
  /** Where the agent's sats come from and change returns; null while locked. */
  paymentAddress: string | null;
  /** Where cats land; null while locked. */
  ordinalsAddress: string | null;
  /** The spendable sats of the payment address (no cat, no asset); null while locked. */
  spendableSats: number | null;
  /** The per-action limit and what is left of today's (UTC); null without a policy. */
  limits: { perActionSats: number; remainingTodaySats: number } | null;
  /** What to do next, in one sentence. */
  next: string;
}

/** One cat of `list_cats`. */
interface ListedCat {
  catId: string;
  catNumber: number;
  outpoint: { txid: string; vout: number };
  valueSats: number | null;
}

/** `fee_rates`: the wallet's three tiers, sat/vB. */
interface FeeRatesAnswer {
  fastSatPerVb: number;
  normalSatPerVb: number;
  slowSatPerVb: number;
}

interface MakeProbeWiresArgs {
  /** Whether the session key exists; its value is not read. */
  isUnlocked(): Promise<boolean>;
  /** The stored redux root (`persist:root`). */
  readRoot(): Promise<unknown>;
  /** The account's public values, pinned to `expected` (`readPublicAccount`). */
  readAccount(expected: ExpectedAccount): Promise<AccountPublic>;
  /** `SpendLedger.spentToday`. */
  spentToday(accountId: string): Promise<number>;
  /** The `available` bucket of the native-segwit descriptor. */
  availableUtxos(fingerprint: string, nativeSegwitDescriptor: string): Promise<CoreFundingUtxo[]>;
  cat21OrdClient: Pick<Cat21OrdApiClient, 'fetchAddressCat21s' | 'fetchCat21' | 'fetchStatus'>;
  /** The wallet's fee rates (`fetchBitcoinFeeRates`, fresh). */
  feeRates(): Promise<{
    high: { rate: number };
    standard: { rate: number };
    low: { rate: number };
  }>;
}

function nextStep(unlocked: boolean, hasAccount: boolean, policy: AgentPolicy | null): string {
  if (!hasAccount) {
    return 'The wallet has no active account on a known network: ask the person to open the wallet and pick an account.';
  }
  if (!unlocked) {
    return 'The wallet is locked: ask the person to unlock it, then call wallet_status again.';
  }
  if (!policy || !policy.enabled) {
    return 'Agent mode is off: only the person can turn it on in the wallet. Calls with mode manual ask the person.';
  }
  return 'Ready: call list_cats, fee_rates or bazaar_listings, or act with a cat21_* tool within the limits.';
}

/** The `<txid>:<vout>:<offset>` satpoint of a cat as its outpoint; anything else throws. */
function outpointOf(satpoint: string): { txid: string; vout: number } {
  const match = /^([0-9a-f]{64}):(0|[1-9]\d{0,9}):\d+$/u.exec(satpoint);
  if (!match) throw new Error(`cat21-ord sent a malformed satpoint: ${satpoint}`);
  return { txid: match[1], vout: Number(match[2]) };
}

/** A read the status can do without: its failure reports null, not an error. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

export function makeReadOnlyProbeWires(args: MakeProbeWiresArgs) {
  // Calls that overlap share one read of the account's public values, so a
  // burst of probes decrypts the seed once; the result lives only until that
  // read settles, nothing is kept between calls.
  const reading = new Map<string, Promise<AccountPublic>>();
  function readAccountOnce(expected: ExpectedAccount): Promise<AccountPublic> {
    const key = `${expected.accountId}/${expected.network}`;
    const inFlight = reading.get(key);
    if (inFlight) return inFlight;
    const read = args.readAccount(expected).finally(() => reading.delete(key));
    reading.set(key, read);
    return read;
  }

  /** The unlocked account's public values, or a refusal that names the fix. */
  async function unlockedAccount() {
    if (!(await args.isUnlocked())) {
      throw new Error('The wallet is locked: ask the person to unlock it.');
    }
    const stored = storedAgentAccount(await args.readRoot(), args.readRoot);
    if (!stored) throw new Error('The wallet has no active account on a known network.');
    return { stored, account: await readAccountOnce(stored.expected) };
  }

  return {
    async readWalletStatus(): Promise<WalletStatusAnswer> {
      const unlocked = await args.isUnlocked();
      const root = await args.readRoot();
      const network = decodeWalletProbeState(root).bitcoinNetwork;
      const stored = storedAgentAccount(root, args.readRoot);
      const policy = stored?.policy ?? null;
      const spent =
        policy && stored ? await orNull(() => args.spentToday(stored.expected.accountId)) : null;
      const status: WalletStatusAnswer = {
        connected: true,
        unlocked,
        network,
        agentMode: policy?.enabled ? 'active' : 'off',
        paymentAddress: null,
        ordinalsAddress: null,
        spendableSats: null,
        // Unknown while the ledger cannot be read: null, not a guess.
        limits:
          policy && spent !== null
            ? {
                perActionSats: policy.maxSpendPerActionSats,
                remainingTodaySats: Math.max(0, policy.dailyCapSats - spent),
              }
            : null,
        next: nextStep(unlocked, stored !== null, policy),
      };
      if (!unlocked || !stored) return status;
      const account = await readAccountOnce(stored.expected);
      const [fingerprint] = stored.expected.accountId.split(':');
      // A coin read that fails leaves the balance unknown; the status stands.
      const utxos = await orNull(() =>
        args.availableUtxos(fingerprint, account.nativeSegwitDescriptor)
      );
      return {
        ...status,
        paymentAddress: account.paymentAddress,
        ordinalsAddress: account.ordinalsAddress,
        spendableSats: utxos ? utxos.reduce((sum, u) => sum + u.value, 0) : null,
      };
    },

    async listCatsAtActiveAccount(): Promise<ListedCat[]> {
      const { account } = await unlockedAccount();
      const { cats } = await args.cat21OrdClient.fetchAddressCat21s(account.ordinalsAddress);
      return Promise.all(
        cats.map(async catId => {
          const cat = await args.cat21OrdClient.fetchCat21(catId);
          return {
            catId,
            catNumber: cat.number,
            outpoint: outpointOf(cat.satpoint),
            valueSats: cat.value ?? null,
          };
        })
      );
    },

    async readFeeRates(): Promise<FeeRatesAnswer> {
      const { high, standard, low } = await args.feeRates();
      return { fastSatPerVb: high.rate, normalSatPerVb: standard.rate, slowSatPerVb: low.rate };
    },

    async readCat21OrdStatus() {
      try {
        const status = await args.cat21OrdClient.fetchStatus();
        return { reachable: true, height: status.height, cats: status.cats };
      } catch {
        return { reachable: false };
      }
    },
  };
}
