import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { Form, Formik } from 'formik';
import { Box, Flex, Grid, styled } from 'leather-styles/jsx';
import type { AgentActionKind, AgentPolicy } from 'ordpool-sdk/core';

import { Button } from '@leather.io/ui';

import { type AccountLimits, type LimitsNotSaved, isSameLimits } from '@shared/cat21/agent-limits';
import {
  AGENT_OPERATION_KINDS,
  CHECKING_LIMITS,
  LIMITS_NOT_READ,
} from '@shared/cat21/stored-agent-policy';

import { useCurrentAccountDisplayName } from '@app/common/hooks/account/use-account-names';
import { useIsShown } from '@app/common/hooks/use-is-shown';
import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import { AgentLimitsNotice } from '@app/features/agent-limits-notice/agent-limits-notice';
import { useToast } from '@app/features/toasts/use-toast';
import {
  turnAgentModeOff,
  useCurrentAgentPolicyAccountKey,
  useSaveAgentPolicyFor,
} from '@app/store/agent-policy/agent-policy.hooks';
import { useAgentLimits, useAgentModeOffTaken } from '@app/store/agent-policy/use-agent-limits';

import { Cat21FormField } from '../cat21-shared/cat21-form-field';
import { shownFieldErrors } from '../cat21-shared/field-errors';
import {
  ALLOWED_ACTIONS_NOTE,
  isFromThisForm,
  storedBeside,
  validateAndCoerceWizardValues,
  wizardValuesOf,
} from './cat21-agent-policy-wizard.helper';

/**
 * Human-readable label per operation kind. Kept colocated with the
 * wizard because no other consumer needs this mapping.
 */
const OPERATION_LABELS: Record<AgentActionKind, string> = {
  cat21_mint: 'Mint',
  cat21_transfer: 'Send',
  cat21_create_ask: 'List for sale',
  cat21_accept_bid: 'Accept bids',
  cat21_place_bid: 'Place bids',
};

const SWITCHED_ACCOUNT =
  'You switched to another account, so nothing was saved. Check the limits of this account.';

/** What the page says when a change is not stored as asked: what applies now. */
const NOT_SAVED: Record<LimitsNotSaved | 'changed', string> = {
  'old-limits-apply': 'Your limits could not be saved, so your old limits still apply. Try again.',
  'agent-mode-stays-off': 'Your limits could not be saved, so agent mode stays off. Try again.',
  'saved-agent-mode-stays-off': 'Your limits were saved, but agent mode stays off. Try again.',
  'saved-agent-mode-off-for-now':
    'Agent mode is off for now, but this could not be saved. Try again.',
  'agent-mode-off-for-now': 'Agent mode is off for now, but this could not be saved. Try again.',
  'agent-mode-off-may-not-last':
    'Agent mode is off for now, but this could not be saved and may not last. Stop your agent program, then try again.',
  changed: 'The limits were changed in another window. Check them and save again.',
  'limits-not-checked': 'The wallet could not check whether your limits were saved. Try again.',
  'agent-mode-not-checked': 'The wallet could not check whether agent mode is off. Try again.',
};

/**
 * What the page says once agent mode off is stored or held after all; `onceStored` is
 * the sentence for the first of them, null when nothing is left to say.
 */
function onceTaken(
  sentence: string | null,
  by: 'stored' | 'held',
  onceStored: string | null
): string | null {
  const isAboutOff =
    sentence === NOT_SAVED['agent-mode-off-for-now'] ||
    sentence === NOT_SAVED['agent-mode-off-may-not-last'];
  if (!isAboutOff) return sentence;
  if (by === 'held') return NOT_SAVED['agent-mode-off-for-now'];
  return onceStored;
}

/**
 * Cat21 agent-policy wizard (iter 10c).
 *
 * Lets the user configure or re-configure the per-account `AgentPolicy`
 * that gates Path 3 (YOLO / agent mode, see CLAUDE.md). The wizard
 * lands at `RouteUrls.Cat21AgentPolicy` (registered in routes.tsx in a
 * later slice); for now the component is mountable from
 * the settings page once the route entry lands.
 *
 * Conservative design choices:
 *
 *   - Single-page form (not multi-step). Easier to scan and re-edit.
 *   - All caps default to "small dosage" so a user clicking through
 *     without thinking gets a low-blast-radius policy.
 *   - "Save off" supported: a user can pre-set caps with `enabled:
 *     false` and flip on later from the settings page.
 *   - Validation surfaces ALL field errors at once rather than the
 *     first one, so the user can fix the whole form in one pass.
 *
 * The page reads the account's limits (`useAgentLimits`) and pre-fills the form
 * with them. New accounts get the default values.
 *
 * The form belongs to one account: another account starts it anew with that
 * account's limits, and storing refuses limits edited for an account that is
 * not the active one (`useSaveAgentPolicyFor`). It closes once the limits are
 * stored; otherwise it stays open with its values and says what applies. When the
 * stored limits are no longer those it opened with, nothing is stored, and the form
 * shows them beside its own values. A failed save is also told on the page the person
 * has gone to meanwhile. While the limits cannot be read there is no form, and agent
 * mode can still be turned off.
 */
export function Cat21AgentPolicyWizard() {
  const accountKey = useCurrentAgentPolicyAccountKey();
  const [isRefused, setIsRefused] = useState(false);
  return (
    <>
      {isRefused ? (
        <Box px="space.05" pt="space.05" role="alert" data-testid="cat21-agent-policy-refused">
          <ErrorLabel>{SWITCHED_ACCOUNT}</ErrorLabel>
        </Box>
      ) : null}
      <AgentPolicyPage
        key={accountKey}
        accountKey={accountKey}
        onAnotherAccount={() => setIsRefused(true)}
      />
    </>
  );
}

interface AgentPolicyFormProps {
  /** The account whose limits the fields hold. */
  accountKey: string;
  /** Another account is active, so nothing was stored. */
  onAnotherAccount(): void;
}

/** The form, once the limits it opens with are known. */
function AgentPolicyPage(props: AgentPolicyFormProps) {
  const { shown, readAgain } = useAgentLimits(props.accountKey);
  const navigate = useNavigate();
  const toast = useToast();
  const isShown = useIsShown();
  const [isTurningOff, setIsTurningOff] = useState(false);
  // Kept here: the limits may be read while agent mode is turned off, and then the
  // form says what came of it.
  const [notSaved, setNotSaved] = useState<string | null>(null);
  /** What is still to be said of the last save once agent mode off is stored. */
  const onceOffStored = useRef<string | null>(null);
  const onOffTaken = useCallback(
    (by: 'stored' | 'held') =>
      setNotSaved(sentence => onceTaken(sentence, by, onceOffStored.current)),
    []
  );
  useAgentModeOffTaken(props.accountKey, onOffTaken);
  // The form keeps the limits it opened with. Later ones are compared when it saves.
  const [openedWith, setOpenedWith] = useState<AccountLimits | null>(null);
  if (shown.state === 'read' && openedWith === null) setOpenedWith(shown.limits);

  async function turnOff() {
    setIsTurningOff(true);
    setNotSaved(null);
    const { outcome } = await turnAgentModeOff(props.accountKey);
    if (!isShown()) {
      if (outcome !== 'stored') {
        toast.keep({ message: NOT_SAVED[outcome], txids: [], limitsOf: props.accountKey });
      }
      return;
    }
    if (outcome === 'stored') {
      void navigate(-1);
      return;
    }
    setNotSaved(NOT_SAVED[outcome]);
    setIsTurningOff(false);
  }

  if (openedWith !== null) {
    return (
      <>
        <AgentLimitsNotice accountKey={props.accountKey} />
        <AgentPolicyForm
          {...props}
          openedWith={openedWith}
          onStoredNow={setOpenedWith}
          notSaved={notSaved}
          setNotSaved={setNotSaved}
          onceOffStored={onceOffStored}
        />
      </>
    );
  }
  return (
    <Content>
      <Flex direction="column" gap="space.05" px="space.05">
        <styled.h1 textStyle="heading.03">CAT-21 agent mode</styled.h1>
        {shown.state !== 'not-read' ? (
          <styled.p textStyle="body.02" data-testid="cat21-agent-policy-reading">
            {CHECKING_LIMITS}
          </styled.p>
        ) : (
          <>
            <ErrorLabel role="alert" data-testid="cat21-agent-policy-not-read">
              {LIMITS_NOT_READ}
            </ErrorLabel>
            <Button
              variant="outline"
              fullWidth
              onClick={readAgain}
              type="button"
              data-testid="cat21-agent-policy-read-again"
            >
              Try again
            </Button>
            <Button
              variant="outline"
              fullWidth
              onClick={() => void turnOff()}
              disabled={isTurningOff}
              type="button"
              data-testid="cat21-agent-policy-turn-off"
            >
              Turn agent mode off
            </Button>
            {notSaved ? (
              <ErrorLabel role="alert" data-testid="cat21-agent-policy-not-turned-off">
                {notSaved}
              </ErrorLabel>
            ) : null}
          </>
        )}
      </Flex>
    </Content>
  );
}

/** The stored value of a field, where it differs from the typed one. */
function StoredNow({ name, value }: { name: string; value?: string }) {
  if (value === undefined) return null;
  return (
    <styled.span
      textStyle="caption.01"
      overflowWrap="anywhere"
      data-testid={`cat21-agent-policy-stored-${name}`}
    >
      Stored now: {value}
    </styled.span>
  );
}

interface OpenFormProps extends AgentPolicyFormProps {
  /** The limits the next save goes by: those the form opened with, or has shown since. */
  openedWith: AccountLimits;
  onStoredNow(limits: AccountLimits): void;
  /** What applies after a change that is not stored. */
  notSaved: string | null;
  setNotSaved(sentence: string | null): void;
  /** Set by a save: other values it had are still only in the form, or are saved. */
  onceOffStored: { current: string | null };
}

function AgentPolicyForm({
  accountKey,
  onAnotherAccount,
  openedWith,
  onStoredNow,
  notSaved,
  setNotSaved,
  onceOffStored,
}: OpenFormProps) {
  const navigate = useNavigate();
  const savePolicyFor = useSaveAgentPolicyFor();
  const { data: accountName } = useCurrentAccountDisplayName();
  const [globalError, setGlobalError] = useState<string | null>(null);
  // Shown beside the typed values once they are not what the form opened with.
  const [storedNow, setStoredNow] = useState<AccountLimits | null>(null);
  const tried = useRef<AgentPolicy[]>([]);
  const toast = useToast();

  // Saving takes a moment. A person who has gone to another page by then stays there.
  const isShown = useIsShown();

  // Formik treats `initialValues` as stable: a fresh object reference
  // on every render makes it think the user-entered values should be
  // reset. The values the form opens with stay its initial ones.
  const [initialValues] = useState(() => wizardValuesOf(openedWith));
  const isUnreadable = openedWith === 'unreadable';

  async function save(policy: AgentPolicy) {
    tried.current.push(policy);
    const hasOther =
      typeof openedWith === 'string' ||
      !isSameLimits({ ...openedWith, enabled: policy.enabled }, policy);
    onceOffStored.current = hasOther ? NOT_SAVED['agent-mode-stays-off'] : null;
    const saved = await savePolicyFor(accountKey, policy, openedWith);
    if (saved === 'another-account' || saved.outcome !== 'changed') return saved;
    const isOwn = isFromThisForm(saved.stored, { openedWith, tried: tried.current });
    // An earlier save of this form, stored after all: the new values go onto it.
    return isOwn ? savePolicyFor(accountKey, policy, saved.stored) : saved;
  }

  return (
    <Formik
      initialValues={initialValues}
      onSubmit={async (values, { setSubmitting }) => {
        const result = validateAndCoerceWizardValues(values);
        if (!result.ok) {
          setGlobalError('Please fix the highlighted fields.');
          // A refused submit leaves the form open: the button works again.
          setSubmitting(false);
          return;
        }
        setGlobalError(null);
        setNotSaved(null);
        const saved = await save(result.policy);
        if (saved === 'another-account') {
          onAnotherAccount();
          setSubmitting(false);
          return;
        }
        if (saved.outcome === 'stored') {
          if (isShown()) void navigate(-1);
          return;
        }
        if (!isShown()) {
          // The page that could say it is gone, so it stays until the person closes it.
          toast.keep({ message: NOT_SAVED[saved.outcome], txids: [], limitsOf: accountKey });
          return;
        }
        if (saved.outcome === 'changed') {
          setStoredNow(saved.stored);
          onStoredNow(saved.stored);
        }
        // The next try goes by what this one has stored.
        if (
          saved.outcome === 'saved-agent-mode-stays-off' ||
          saved.outcome === 'saved-agent-mode-off-for-now'
        ) {
          onStoredNow({ ...result.policy, enabled: false });
          onceOffStored.current = NOT_SAVED['saved-agent-mode-stays-off'];
        }
        setNotSaved(NOT_SAVED[saved.outcome]);
        setSubmitting(false);
      }}
    >
      {({ handleChange, handleSubmit, values, isSubmitting, setFieldValue }) => {
        const validation = validateAndCoerceWizardValues(values);
        const fieldErrors = shownFieldErrors(validation, globalError !== null);
        const beside = storedNow === null ? {} : storedBeside(storedNow, values);

        return (
          <Content>
            <Flex direction="column" gap="space.05" px="space.05">
              <styled.h1 textStyle="heading.03">CAT-21 agent mode</styled.h1>
              <styled.p textStyle="label.02" data-testid="cat21-agent-policy-account">
                Limits of {accountName}
              </styled.p>
              <styled.p textStyle="body.02" data-testid="cat21-agent-policy-intro">
                Set what AI agents you connect to this wallet may do with your cats without asking
                you each time: how much they may spend, at what fee rate, with whom, and the lowest
                price they may sell at. These limits also apply when you mint, send, list or buy
                cats yourself in this wallet. Turning agent mode off keeps them.
              </styled.p>
              {isUnreadable && !isSubmitting && !notSaved ? (
                <ErrorLabel data-testid="cat21-agent-policy-unreadable">
                  Your spending limits could not be read. Check these and save them.
                </ErrorLabel>
              ) : null}
              <Form data-testid="cat21-agent-policy-form">
                <Flex direction="column" gap="space.04">
                  <Cat21FormField
                    label="Agent mode enabled"
                    name="enabled"
                    type="checkbox"
                    checked={values.enabled}
                    onChange={handleChange}
                  />
                  <StoredNow name="enabled" value={beside.enabled} />
                  <Cat21FormField
                    label="Per-action cap (sat)"
                    name="maxSpendPerActionSats"
                    value={values.maxSpendPerActionSats}
                    onChange={handleChange}
                    error={fieldErrors?.maxSpendPerActionSats}
                  />
                  <StoredNow name="maxSpendPerActionSats" value={beside.maxSpendPerActionSats} />
                  <Cat21FormField
                    label="Daily cap (sat)"
                    name="dailyCapSats"
                    value={values.dailyCapSats}
                    onChange={handleChange}
                    error={fieldErrors?.dailyCapSats}
                  />
                  <StoredNow name="dailyCapSats" value={beside.dailyCapSats} />
                  <Cat21FormField
                    label="Max fee-rate (sat/vB)"
                    name="maxFeeRateSatPerVbyte"
                    type="number"
                    step="any"
                    value={values.maxFeeRateSatPerVbyte}
                    onChange={handleChange}
                    error={fieldErrors?.maxFeeRateSatPerVbyte}
                  />
                  <StoredNow name="maxFeeRateSatPerVbyte" value={beside.maxFeeRateSatPerVbyte} />
                  <Cat21FormField
                    label="Floor price per cat (sat)"
                    name="floorPriceSatsPerCat"
                    value={values.floorPriceSatsPerCat}
                    onChange={handleChange}
                    error={fieldErrors?.floorPriceSatsPerCat}
                  />
                  <StoredNow name="floorPriceSatsPerCat" value={beside.floorPriceSatsPerCat} />
                  <Cat21FormField
                    label="Allowed counterparties (one address per line, leave blank to allow any)"
                    name="allowedCounterpartiesRaw"
                    as="textarea"
                    value={values.allowedCounterpartiesRaw}
                    onChange={handleChange}
                  />
                  <StoredNow
                    name="allowedCounterpartiesRaw"
                    value={beside.allowedCounterpartiesRaw}
                  />
                  {/* HACK -- Cat21: what the counterparty allowlist checks,
                      per action (agent-policy-deps.ts). */}
                  <styled.p textStyle="body.02" data-testid="cat21-agent-policy-allowlist-note">
                    Your own addresses always pass. Every address an action pays or trades with must
                    be on the list, exactly as written: a mint&apos;s recipient and tip, a
                    transfer&apos;s recipient, an ask&apos;s payment address, an accepted bid&apos;s
                    buyer addresses, and for a bid the seller and the address the cat sits at.
                  </styled.p>
                  <Flex direction="column" gap="space.01">
                    <styled.span textStyle="label.02">Allowed actions</styled.span>
                    <styled.p textStyle="body.02" data-testid="cat21-agent-policy-actions-note">
                      {ALLOWED_ACTIONS_NOTE}
                    </styled.p>
                    {AGENT_OPERATION_KINDS.map(kind => (
                      <Flex
                        key={kind}
                        as="label"
                        alignItems="center"
                        gap="space.02"
                        textStyle="body.02"
                      >
                        <styled.input
                          type="checkbox"
                          name={`allowedOperations.${kind}`}
                          data-testid={`cat21-agent-policy-op-${kind}`}
                          checked={values.allowedOperations[kind]}
                          onChange={e =>
                            void setFieldValue(`allowedOperations.${kind}`, e.target.checked)
                          }
                        />
                        {OPERATION_LABELS[kind]}
                        <StoredNow name={kind} value={beside[kind]} />
                      </Flex>
                    ))}
                    {fieldErrors?.allowedOperations ? (
                      <ErrorLabel data-testid="cat21-agent-policy-no-action">
                        {fieldErrors.allowedOperations}
                      </ErrorLabel>
                    ) : null}
                  </Flex>
                  {/* Shown while a field still has an error, so a fixed form reads clean. */}
                  {globalError && !validation.ok ? <ErrorLabel>{globalError}</ErrorLabel> : null}
                  {notSaved ? (
                    <ErrorLabel role="alert" data-testid="cat21-agent-policy-not-saved">
                      {notSaved}
                    </ErrorLabel>
                  ) : null}
                </Flex>
              </Form>
              <Grid columns={2} gap="space.03" pt="space.05">
                <Button
                  variant="outline"
                  fullWidth
                  onClick={() => {
                    void navigate(-1);
                  }}
                  type="button"
                >
                  Cancel
                </Button>
                <Button
                  variant="solid"
                  fullWidth
                  disabled={isSubmitting}
                  onClick={() => handleSubmit()}
                  type="button"
                  data-testid="cat21-agent-policy-save"
                >
                  Save policy
                </Button>
              </Grid>
            </Flex>
          </Content>
        );
      }}
    </Formik>
  );
}
