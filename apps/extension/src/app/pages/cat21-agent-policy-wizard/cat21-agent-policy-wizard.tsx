import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import { Form, Formik } from 'formik';
import { Box, Flex, Grid, styled } from 'leather-styles/jsx';
import type { AgentActionKind } from 'ordpool-sdk/core';

import { Button } from '@leather.io/ui';

import { AGENT_OPERATION_KINDS, readStoredAgentPolicy } from '@shared/cat21/stored-agent-policy';

import { useCurrentAccountDisplayName } from '@app/common/hooks/account/use-account-names';
import { useIsShown } from '@app/common/hooks/use-is-shown';
import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import {
  useAgentPolicyForCurrentAccount,
  useCurrentAgentPolicyAccountKey,
  useReadLimitsFirst,
  useSaveAgentPolicyFor,
} from '@app/store/agent-policy/agent-policy.hooks';
import type { StoredOrApplying } from '@app/store/agent-policy/confirm-limits';

import { Cat21FormField } from '../cat21-shared/cat21-form-field';
import { shownFieldErrors } from '../cat21-shared/field-errors';
import {
  ALLOWED_ACTIONS_NOTE,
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

/** What the page says when the limits are not stored: what applies now. */
const NOT_SAVED: Record<Exclude<StoredOrApplying, 'stored'>, string> = {
  'old-limits-apply': 'Your limits could not be saved, so your old limits still apply. Try again.',
  'agent-mode-stays-off': 'Your limits could not be saved, so agent mode stays off. Try again.',
  'agent-mode-still-on': 'Agent mode could not be turned off. Try again.',
  'limits-not-checked': 'The wallet could not check whether your limits were saved. Try again.',
  'agent-mode-not-checked': 'The wallet could not check whether agent mode is off. Try again.',
};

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
 * The component reads any existing policy via
 * `useAgentPolicyForCurrentAccount` and pre-fills the form with it.
 * New accounts get the default values.
 *
 * The form belongs to one account: another account starts it anew with that
 * account's limits, and storing refuses limits edited for an account that is
 * not the active one (`useStoreAgentPolicyFor`). It closes once the limits are
 * stored; otherwise it stays open with its values and says what applies.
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
  const { reading, readAgain } = useReadLimitsFirst(props.accountKey);
  if (reading === 'done') return <AgentPolicyForm {...props} />;
  return (
    <Content>
      <Flex direction="column" gap="space.05" px="space.05">
        <styled.h1 textStyle="heading.03">CAT-21 agent mode</styled.h1>
        {reading === 'reading' ? (
          <styled.p textStyle="body.02" data-testid="cat21-agent-policy-reading">
            Checking your spending limits…
          </styled.p>
        ) : (
          <>
            <ErrorLabel role="alert" data-testid="cat21-agent-policy-not-read">
              {NOT_SAVED['limits-not-checked']}
            </ErrorLabel>
            <Button
              variant="outline"
              fullWidth
              onClick={() => void readAgain()}
              type="button"
              data-testid="cat21-agent-policy-read-again"
            >
              Try again
            </Button>
          </>
        )}
      </Flex>
    </Content>
  );
}

function AgentPolicyForm({ accountKey, onAnotherAccount }: AgentPolicyFormProps) {
  const navigate = useNavigate();
  const existingPolicy = useAgentPolicyForCurrentAccount();
  const savePolicyFor = useSaveAgentPolicyFor();
  const { data: accountName } = useCurrentAccountDisplayName();
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [notSaved, setNotSaved] = useState<string | null>(null);

  // Saving takes a moment. A person who has gone to another page by then stays there.
  const isShown = useIsShown();

  // Formik treats `initialValues` as stable: a fresh object reference
  // on every render makes it think the user-entered values should be
  // reset. Memoize against the upstream policy so editing a field
  // doesn't blow the form away.
  const initialValues = useMemo(() => wizardValuesOf(existingPolicy), [existingPolicy]);
  const isUnreadable =
    existingPolicy !== undefined && readStoredAgentPolicy(existingPolicy) === null;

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
        const saved = await savePolicyFor(accountKey, result.policy);
        if (saved === 'another-account') {
          onAnotherAccount();
          setSubmitting(false);
          return;
        }
        if (saved !== 'stored') {
          setNotSaved(NOT_SAVED[saved]);
          setSubmitting(false);
          return;
        }
        if (isShown()) void navigate(-1);
      }}
    >
      {({ handleChange, handleSubmit, values, isSubmitting, setFieldValue }) => {
        const validation = validateAndCoerceWizardValues(values);
        const fieldErrors = shownFieldErrors(validation, globalError !== null);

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
                  <Cat21FormField
                    label="Per-action cap (sat)"
                    name="maxSpendPerActionSats"
                    value={values.maxSpendPerActionSats}
                    onChange={handleChange}
                    error={fieldErrors?.maxSpendPerActionSats}
                  />
                  <Cat21FormField
                    label="Daily cap (sat)"
                    name="dailyCapSats"
                    value={values.dailyCapSats}
                    onChange={handleChange}
                    error={fieldErrors?.dailyCapSats}
                  />
                  <Cat21FormField
                    label="Max fee-rate (sat/vB)"
                    name="maxFeeRateSatPerVbyte"
                    type="number"
                    step="any"
                    value={values.maxFeeRateSatPerVbyte}
                    onChange={handleChange}
                    error={fieldErrors?.maxFeeRateSatPerVbyte}
                  />
                  <Cat21FormField
                    label="Floor price per cat (sat)"
                    name="floorPriceSatsPerCat"
                    value={values.floorPriceSatsPerCat}
                    onChange={handleChange}
                    error={fieldErrors?.floorPriceSatsPerCat}
                  />
                  <Cat21FormField
                    label="Allowed counterparties (one address per line, leave blank to allow any)"
                    name="allowedCounterpartiesRaw"
                    as="textarea"
                    value={values.allowedCounterpartiesRaw}
                    onChange={handleChange}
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
