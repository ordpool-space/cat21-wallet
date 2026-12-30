import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { Form, Formik } from 'formik';
import { Flex, Grid, styled } from 'leather-styles/jsx';
import { NBSP, formatSatAmount } from 'ordpool-sdk/core';

import { Button } from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';

import { useMadeFor } from '@app/common/made-for';
import { currentPageLoad } from '@app/common/page-load';
import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import { StartAgainNote } from '@app/routes/start-again-note';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useNativeSegwitAccountIndexAddressIndexZero } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';

import { Cat21FormField } from '../cat21-shared/cat21-form-field';
import { parseCatNumberField } from '../cat21-shared/cat-number-field';
import { shownFieldErrors } from '../cat21-shared/field-errors';
import { FormFields } from '../cat21-shared/form-fields';
import { prefilledCatNumberOf } from '../cat21-shared/prefilled-cat-number';
import { useCatLookup } from '../cat21-shared/use-cat-lookup';
import { useFormOwner } from '../cat21-shared/use-form-owner';
import {
  type Cat21CreateAskFormValues,
  DEFAULT_CREATE_ASK_FORM_VALUES,
  createAskIntentFor,
  ownPayoutError,
  validateAndCoerceCreateAskForm,
} from './cat21-create-ask-form.helper';
import { useCat21AskFor } from './use-cat21-ask';

/**
 * Manual List-for-sale form (iter 13e). Standalone form-only page;
 * routes through `Cat21CreateAskConfirm` with the intent in
 * `location.state.intent`. The cat is named by its number: the cat list's
 * button deep-links with `location.state.prefilledCatNumber`, and the page
 * looks up the cat id the intent carries. The payout is always the
 * account's own payment address, the only one an ask may pay; a
 * `prefilledPaymentAddress` in the state is that same address and not read.
 *
 * Note: this flow does NOT broadcast a Bitcoin tx; it emits a
 * structured ask the user / agent publishes off-chain. The
 * wallet's `createAsk` RPC returns `{ kind: 'ask', ask }`
 * and the confirm route shows the ask details.
 */
export function Cat21CreateAskPage() {
  return <CreateAskForm key={useFormOwner()} />;
}

function CreateAskForm() {
  const navigate = useNavigate();
  const location = useLocation();
  const madeFor = useMadeFor();
  const prefilledCatNumber = prefilledCatNumberOf(location.state, madeFor);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [catLookupError, setCatLookupError] = useState<string | null>(null);
  // The ask's payout: this account's payment address, the only one the
  // wallet settles a sale to. The hook answers undefined until the account's
  // native segwit key is derived, its type notwithstanding.
  const derivedPaymentAddress: unknown =
    useNativeSegwitAccountIndexAddressIndexZero(useCurrentAccountId());
  const ownPaymentAddress = typeof derivedPaymentAddress === 'string' ? derivedPaymentAddress : '';

  // Deep-linked from the cat list ("List for sale" on a specific cat)
  // → prefilledCatNumber. Look up any existing orderbook ask for it so we
  // can show "already listed for X" + an Unlist button, driven off the
  // stable prefill (not the live form field, which would re-query per
  // keystroke and pull a hook into Formik's render prop).
  const ask = useCat21AskFor(prefilledCatNumber);

  const { form, lookUp } = useCatLookup<Cat21CreateAskFormValues>();

  const initialValues: Cat21CreateAskFormValues = {
    ...DEFAULT_CREATE_ASK_FORM_VALUES,
    catNumber: prefilledCatNumber === null ? '' : String(prefilledCatNumber),
    paymentAddress: ownPaymentAddress,
  };

  if (ownPaymentAddress === '') {
    return (
      <Content>
        <styled.p textStyle="body.02" px="space.05" data-testid="cat21-create-ask-no-address">
          This account has no payment address yet. Open the wallet&apos;s receive screen once, then
          come back to list a cat.
        </styled.p>
      </Content>
    );
  }

  return (
    <Formik
      // The form starts again once the account's payment address is derived.
      key={ownPaymentAddress}
      innerRef={form}
      initialValues={initialValues}
      onSubmit={async (values, { setSubmitting }) => {
        const result = validateAndCoerceCreateAskForm(values);
        if (!result.ok || ownPayoutError(values.paymentAddress, ownPaymentAddress)) {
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
        void navigate(RouteUrls.Cat21CreateAskConfirm, {
          state: {
            intent: createAskIntentFor(result, cat.catId),
            catNumber: result.catNumber,
            madeFor,
            madeIn: currentPageLoad(),
          },
        });
      }}
    >
      {({ handleChange, handleSubmit, values, isSubmitting }) => {
        const validation = validateAndCoerceCreateAskForm(values);
        const fieldErrors = shownFieldErrors(validation, globalError !== null);
        const payoutError =
          fieldErrors?.paymentAddress ?? ownPayoutError(values.paymentAddress, ownPaymentAddress);
        // The title and the "already listed" panel name the cat the field
        // holds now; the panel belongs to the prefilled cat only.
        const typedCat = parseCatNumberField(values.catNumber);
        const typedCatNumber = typedCat.ok ? typedCat.catNumber : null;
        const showsPrefilledCat = typedCatNumber !== null && typedCatNumber === prefilledCatNumber;

        return (
          <Content>
            <Flex direction="column" gap="space.05" px="space.05">
              <styled.h1 textStyle="heading.03">
                {typedCatNumber === null
                  ? 'List a cat for sale'
                  : `List Cat${NBSP}#${typedCatNumber} for sale`}
              </styled.h1>
              <StartAgainNote />
              <styled.p textStyle="body.02">
                Set an asking price and publish this cat to the CAT-21 orderbook. Buyers browse the
                orderbook and can purchase it at your price. You can change the price by listing it
                again, or take it down any time.
              </styled.p>
              {showsPrefilledCat && ask.view.step === 'listed' ? (
                <Flex
                  direction="column"
                  gap="space.02"
                  p="space.04"
                  bg="ink.background-secondary"
                  borderRadius="sm"
                  data-testid="cat21-already-listed"
                >
                  <styled.p textStyle="label.02">
                    Currently listed for {formatSatAmount(ask.view.askSats)}
                  </styled.p>
                  <Button
                    variant="outline"
                    fullWidth
                    type="button"
                    onClick={() => ask.unlist()}
                    data-testid="cat21-unlist"
                  >
                    Unlist
                  </Button>
                </Flex>
              ) : null}
              {ask.view.step === 'unlisting' ? (
                <styled.p textStyle="body.02" color="ink.text-subdued">
                  Taking the ask down…
                </styled.p>
              ) : null}
              {ask.view.step === 'unlisted' ? (
                <styled.p textStyle="body.02" data-testid="cat21-unlisted">
                  Ask removed.
                </styled.p>
              ) : null}
              <Form data-testid="cat21-create-ask-form">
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
                    label="Asking price (sat)"
                    name="priceSats"
                    value={values.priceSats}
                    onChange={handleChange}
                    error={fieldErrors?.priceSats}
                  />
                  <Cat21FormField
                    label="Payment address (where the BTC lands)"
                    name="paymentAddress"
                    value={values.paymentAddress}
                    onChange={handleChange}
                    error={payoutError}
                  />
                  <styled.p
                    textStyle="caption.01"
                    color="ink.text-subdued"
                    data-testid="cat21-create-ask-payout-hint"
                  >
                    The price is paid to this wallet&apos;s payment address. This wallet can only
                    complete a sale that pays it there.
                  </styled.p>
                  {/* Shown while a field still has an error, so a fixed form reads clean. */}
                  {globalError && (fieldErrors || payoutError) ? (
                    <ErrorLabel>{globalError}</ErrorLabel>
                  ) : null}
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
                  data-testid="cat21-create-ask-form-submit"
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
