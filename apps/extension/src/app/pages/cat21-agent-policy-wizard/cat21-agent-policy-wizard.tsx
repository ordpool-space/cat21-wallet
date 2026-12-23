import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';

import { Form, Formik } from 'formik';
import { Box, Flex, Grid, styled } from 'leather-styles/jsx';
import type { AgentActionKind } from 'ordpool-sdk/core';

import { Button } from '@leather.io/ui';

import { useCurrentAccountDisplayName } from '@app/common/hooks/account/use-account-names';
import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import {
  useAgentPolicyForCurrentAccount,
  useCurrentAgentPolicyAccountKey,
  useStoreAgentPolicyFor,
} from '@app/store/agent-policy/agent-policy.hooks';

import { Cat21FormField } from '../cat21-shared/cat21-form-field';
import { shownFieldErrors } from '../cat21-shared/field-errors';
import {
  AGENT_OPERATION_KINDS,
  type AgentPolicyWizardValues,
  DEFAULT_WIZARD_VALUES,
  validateAndCoerceWizardValues,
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
 * not the active one (`useStoreAgentPolicyFor`).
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
      <AgentPolicyForm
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

function AgentPolicyForm({ accountKey, onAnotherAccount }: AgentPolicyFormProps) {
  const navigate = useNavigate();
  const existingPolicy = useAgentPolicyForCurrentAccount();
  const storePolicyFor = useStoreAgentPolicyFor();
  const { data: accountName } = useCurrentAccountDisplayName();
  const [globalError, setGlobalError] = useState<string | null>(null);

  // Formik treats `initialValues` as stable: a fresh object reference
  // on every render makes it think the user-entered values should be
  // reset. Memoize against the upstream policy so editing a field
  // doesn't blow the form away.
  const initialValues = useMemo<AgentPolicyWizardValues>(
    () =>
      existingPolicy
        ? {
            enabled: existingPolicy.enabled,
            maxSpendPerActionSats: String(existingPolicy.maxSpendPerActionSats),
            dailyCapSats: String(existingPolicy.dailyCapSats),
            maxFeeRateSatPerVbyte: String(existingPolicy.maxFeeRateSatPerVbyte),
            floorPriceSatsPerCat: String(existingPolicy.floorPriceSatsPerCat),
            allowedCounterpartiesRaw: existingPolicy.allowedCounterparties.join('\n'),
            // An existing policy without `allowedOperations` means "no
            // restriction"; render every kind checked. An explicit
            // non-empty list checks only the listed kinds. The coerce
            // step on save collapses all-checked back to omitted.
            allowedOperations: AGENT_OPERATION_KINDS.reduce(
              (acc, k) => {
                acc[k] = existingPolicy.allowedOperations?.includes(k) ?? true;
                return acc;
              },
              {} as Record<AgentActionKind, boolean>
            ),
          }
        : DEFAULT_WIZARD_VALUES,
    [existingPolicy]
  );

  return (
    <Formik
      initialValues={initialValues}
      onSubmit={(values, { setSubmitting }) => {
        const result = validateAndCoerceWizardValues(values);
        if (!result.ok) {
          setGlobalError('Please fix the highlighted fields.');
          // A refused submit leaves the form open: the button works again.
          setSubmitting(false);
          return;
        }
        setGlobalError(null);
        if (!storePolicyFor(accountKey, result.policy)) {
          onAnotherAccount();
          setSubmitting(false);
          return;
        }
        void navigate(-1);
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
                    <styled.label textStyle="label.02">
                      Allowed operations (check at least one; all-checked = no restriction)
                    </styled.label>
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
                  </Flex>
                  {/* Shown while a field still has an error, so a fixed form reads clean. */}
                  {globalError && !validation.ok ? <ErrorLabel>{globalError}</ErrorLabel> : null}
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
