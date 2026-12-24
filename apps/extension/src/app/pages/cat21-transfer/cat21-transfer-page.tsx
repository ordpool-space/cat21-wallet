import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { Form, Formik } from 'formik';
import { Flex, Grid, styled } from 'leather-styles/jsx';

import { Button } from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';

import { useMadeFor } from '@app/common/made-for';
import { currentPageLoad } from '@app/common/page-load';
import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import { StartAgainNote } from '@app/routes/start-again-note';

import { Cat21FormField } from '../cat21-shared/cat21-form-field';
import { FormFields } from '../cat21-shared/form-fields';
import { prefilledCatNumberOf } from '../cat21-shared/prefilled-cat-number';
import { useCatLookup } from '../cat21-shared/use-cat-lookup';
import { useFormOwner } from '../cat21-shared/use-form-owner';
import {
  type Cat21TransferFormValues,
  DEFAULT_TRANSFER_FORM_VALUES,
  transferIntentFor,
  validateAndCoerceTransferForm,
} from './cat21-transfer-form.helper';

/**
 * Manual Send form (iter 13d). Standalone form-only page; routes through
 * `Cat21TransferConfirm` with the intent in `location.state.intent`. The cat
 * is named by its number: the cat list's Send button deep-links with
 * `location.state.prefilledCatNumber`, and the page looks up the cat id the
 * intent carries.
 */
export function Cat21TransferPage() {
  return <TransferForm key={useFormOwner()} />;
}

function TransferForm() {
  const navigate = useNavigate();
  const location = useLocation();
  const madeFor = useMadeFor();
  const prefilledCatNumber = prefilledCatNumberOf(location.state, madeFor);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [catLookupError, setCatLookupError] = useState<string | null>(null);

  const { form, lookUp } = useCatLookup<Cat21TransferFormValues>();

  const initialValues: Cat21TransferFormValues = {
    ...DEFAULT_TRANSFER_FORM_VALUES,
    catNumber: prefilledCatNumber === null ? '' : String(prefilledCatNumber),
  };

  return (
    <Formik
      innerRef={form}
      initialValues={initialValues}
      onSubmit={async (values, { setSubmitting }) => {
        const result = validateAndCoerceTransferForm(values);
        if (!result.ok) {
          setGlobalError('Please fix the highlighted fields.');
          // A refused submit leaves the form open: the button works again.
          setSubmitting(false);
          return;
        }
        setGlobalError(null);
        const cat = await lookUp(values, result.catNumber);
        if (cat === null) return;
        if (!cat.ok) {
          setCatLookupError(cat.error);
          setSubmitting(false);
          return;
        }
        setCatLookupError(null);
        void navigate(RouteUrls.Cat21TransferConfirm, {
          state: {
            intent: transferIntentFor(result, cat.catId),
            catNumber: result.catNumber,
            madeFor,
            madeIn: currentPageLoad(),
          },
        });
      }}
    >
      {({ handleChange, handleSubmit, values, isSubmitting }) => {
        const validation = validateAndCoerceTransferForm(values);
        const fieldErrors = validation.ok ? null : validation.errors;

        return (
          <Content>
            <Flex direction="column" gap="space.05" px="space.05">
              <styled.h1 textStyle="heading.03">Send a cat</styled.h1>
              <StartAgainNote />
              <styled.p textStyle="body.02">
                Send one of your cats to another address. You pay only the network fee; the next
                screen shows it before you sign.
              </styled.p>
              <Form data-testid="cat21-transfer-form">
                <FormFields isOff={isSubmitting}>
                  <Cat21FormField
                    label="Cat number"
                    name="catNumber"
                    value={values.catNumber}
                    onChange={e => {
                      setCatLookupError(null);
                      handleChange(e);
                    }}
                    error={fieldErrors?.catNumber ?? catLookupError ?? undefined}
                  />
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
                  {/* Shown while a field still has an error, so a fixed form reads clean. */}
                  {globalError && !validation.ok ? <ErrorLabel>{globalError}</ErrorLabel> : null}
                </FormFields>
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
                  data-testid="cat21-transfer-form-submit"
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
