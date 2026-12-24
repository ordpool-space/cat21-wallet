import { type RefObject, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { Form, Formik } from 'formik';
import { Flex, Grid, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';

import { useMadeFor } from '@app/common/made-for';
import { currentPageLoad } from '@app/common/page-load';
import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import { StartAgainNote } from '@app/routes/start-again-note';
import { useCurrentAccountTaprootPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';

import { Cat21FormField } from '../cat21-shared/cat21-form-field';
import { useFormOwner } from '../cat21-shared/use-form-owner';
import { DEFAULT_MINT_FORM_VALUES, validateAndCoerceMintForm } from './cat21-mint-form.helper';

/**
 * Manual Mint form (iter 13c). Lets a wallet user start a CAT-21
 * mint without going through cat21.space or an MCP agent. Submit
 * navigates to `RouteUrls.Cat21MintConfirm` with the parsed intent
 * in `location.state.intent`; the confirm route runs the SDK gate,
 * builds the PSBT, opens the Cat21-themed confirm dialog, and on
 * approval signs + broadcasts.
 *
 * This page does NOT run the gate itself; that's downstream's job.
 * Form-level validation only catches "user typed nonsense"; the
 * SDK gate is the security boundary.
 *
 * Another account or network starts the form again. A recipient the person
 * entered goes along, the preset one of the account before does not.
 */
export function Cat21MintPage() {
  const enteredRef = useRef<string | null>(null);
  return <MintForm key={useFormOwner()} enteredRef={enteredRef} />;
}

interface MintFormProps {
  /** The recipient the person entered in place of the preset one, null without one. */
  enteredRef: RefObject<string | null>;
}
function MintForm({ enteredRef }: MintFormProps) {
  const navigate = useNavigate();
  const madeFor = useMadeFor();
  const [enteredBefore] = useState(() => enteredRef.current);
  const [globalError, setGlobalError] = useState<string | null>(null);
  // The cat goes to this account's ordinals (Taproot) address unless the
  // user enters another recipient.
  const createTaprootPayer = useCurrentAccountTaprootPayer();
  const ordinalsAddress =
    createTaprootPayer?.({ addressIndex: 0, changeIndex: 0 }).payment.address ?? '';

  return (
    <Formik
      // Another account starts the form again with its own ordinals address.
      key={ordinalsAddress}
      initialValues={{ ...DEFAULT_MINT_FORM_VALUES, recipient: enteredBefore ?? ordinalsAddress }}
      onSubmit={(values, { setSubmitting }) => {
        const result = validateAndCoerceMintForm(values);
        if (!result.ok) {
          setGlobalError('Please fix the highlighted fields.');
          // A refused submit leaves the form open: the button works again.
          setSubmitting(false);
          return;
        }
        setGlobalError(null);
        void navigate(RouteUrls.Cat21MintConfirm, {
          state: { intent: result.intent, madeFor, madeIn: currentPageLoad() },
        });
      }}
    >
      {({ handleChange, handleSubmit, values, isSubmitting }) => {
        const validation = validateAndCoerceMintForm(values);
        const fieldErrors = validation.ok ? null : validation.errors;
        const { recipient } = values;
        const isPreset = recipient === ordinalsAddress && recipient !== enteredBefore;
        enteredRef.current = recipient === '' || isPreset ? null : recipient;

        return (
          <Content>
            <Flex direction="column" gap="space.05" px="space.05">
              <styled.h1 textStyle="heading.03">Mint a cat</styled.h1>
              <StartAgainNote />
              <styled.p textStyle="body.02">
                Mint a cat for only the network fee. It goes to this wallet&apos;s ordinals address
                unless you enter another one. The next screen shows the full cost before you sign.
              </styled.p>
              <Form data-testid="cat21-mint-form">
                <Flex direction="column" gap="space.04">
                  <Cat21FormField
                    label="Recipient address"
                    name="recipient"
                    value={values.recipient}
                    onChange={handleChange}
                    error={fieldErrors?.recipient}
                  />
                  <Cat21FormField
                    label="Fee rate (sat/vB)"
                    name="feeRate"
                    type="number"
                    step="any"
                    value={values.feeRate}
                    onChange={handleChange}
                    error={fieldErrors?.feeRate}
                  />
                  <Cat21FormField
                    label="Tip address (optional)"
                    name="tipAddress"
                    value={values.tipAddress}
                    onChange={handleChange}
                    error={fieldErrors?.tipAddress}
                  />
                  <Cat21FormField
                    label="Tip (sat, optional)"
                    name="tipValueSats"
                    value={values.tipValueSats}
                    onChange={handleChange}
                    error={fieldErrors?.tipValueSats}
                  />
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
                  data-testid="cat21-mint-form-submit"
                >
                  Review
                </Button>
              </Grid>
            </Flex>
          </Content>
        );
      }}
    </Formik>
  );
}
