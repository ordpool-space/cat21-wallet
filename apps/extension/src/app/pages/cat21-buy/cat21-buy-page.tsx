import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { Form, Formik } from 'formik';
import { Flex, styled } from 'leather-styles/jsx';
import { NBSP, formatSatAmount } from 'ordpool-sdk/core';

import { Button } from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';

import { useMadeFor } from '@app/common/made-for';
import { currentPageLoad } from '@app/common/page-load';
import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import { StartAgainNote } from '@app/routes/start-again-note';

import { Cat21FormField } from '../cat21-shared/cat21-form-field';
import { shownFieldErrors } from '../cat21-shared/field-errors';
import { useFormOwner } from '../cat21-shared/use-form-owner';
import {
  type Cat21BuyFormValues,
  DEFAULT_BUY_FORM_VALUES,
  parseBuyTargetInput,
  validateAndCoerceBuyForm,
} from './cat21-buy-form.helper';
import { useCat21BuyTarget } from './use-cat21-buy-target';

/**
 * Manual Buy form: the BUYER side of the orderbook. Discovery is
 * "permalink + by-number" (the chosen v1 UX): the buyer pastes a
 * shared ask link OR types a cat number, the page resolves the cat +
 * any ask, and the buyer sets a bid. Submitting lands on
 * `Cat21BuyConfirm` with a `Cat21PlaceBidIntent` in `location.state.intent`;
 * the confirm route builds + buyer-signs the bid PSBT and POSTs it
 * to the orderbook as a bid.
 *
 * Optional `location.state.prefilledTarget` deep-links the discovery
 * field (e.g. a "Buy" button on a cat detail elsewhere).
 */
export function Cat21BuyPage() {
  return <BuyForm key={useFormOwner()} />;
}

function BuyForm() {
  const navigate = useNavigate();
  const madeFor = useMadeFor();
  const location = useLocation();
  const state = (location.state as { prefilledTarget?: string } | null) ?? {};

  const [targetInput, setTargetInput] = useState(state.prefilledTarget ?? '');
  const [globalError, setGlobalError] = useState<string | null>(null);
  const target = useCat21BuyTarget();

  const typedTarget = parseBuyTargetInput(targetInput);

  // The cat below belongs to what the field holds: other text has none yet.
  function changeTarget(input: string) {
    setTargetInput(input);
    setGlobalError(null);
    target.reset();
  }

  function lookUp() {
    setGlobalError(null);
    target.resolve(typedTarget);
  }

  const ready = target.view.step === 'ready' ? target.view : null;
  const sellerPaymentAddress = ready?.sellerPaymentAddress ?? null;
  const canBid = ready !== null && sellerPaymentAddress !== null;

  const initialValues: Cat21BuyFormValues = {
    ...DEFAULT_BUY_FORM_VALUES,
    bidSats: ready?.askSats != null ? String(ready.askSats) : '',
  };

  return (
    <Content>
      <Flex direction="column" gap="space.05" px="space.05">
        <styled.h1 textStyle="heading.03">Place a bid</styled.h1>
        <StartAgainNote />
        <styled.p textStyle="body.02">
          Name your price for a cat (a bid, known as an offer in ord). Nothing leaves your wallet
          until the seller accepts. Paste the seller’s ask link, or enter a cat number to find it on
          the orderbook.
        </styled.p>

        <Flex direction="column" gap="space.03">
          <Cat21FormField
            label="Cat number or ask link"
            name="buyTarget"
            value={targetInput}
            onChange={e => changeTarget(e.target.value)}
            error={undefined}
          />
          <Button
            variant="outline"
            fullWidth
            type="button"
            disabled={typedTarget.catNumber === null}
            onClick={lookUp}
            data-testid="cat21-buy-lookup"
          >
            Find cat
          </Button>
        </Flex>

        {target.view.step === 'loading' ? (
          <styled.p textStyle="body.02" color="ink.text-subdued">
            Looking up the cat…
          </styled.p>
        ) : null}
        {target.view.step === 'not-found' ? (
          <ErrorLabel data-testid="cat21-buy-not-found">
            No cat with that number was found on cat21-ord.
          </ErrorLabel>
        ) : null}
        {target.view.step === 'error' ? (
          <ErrorLabel data-testid="cat21-buy-target-error">
            Could not look up the cat: {target.view.detail}
          </ErrorLabel>
        ) : null}

        {ready ? (
          <Flex
            direction="column"
            gap="space.02"
            p="space.04"
            bg="ink.background-secondary"
            borderRadius="sm"
            data-testid="cat21-buy-target-ready"
          >
            <styled.p textStyle="label.02">
              Cat{NBSP}#{ready.catNumber}
            </styled.p>
            {ready.askSats != null ? (
              <styled.p textStyle="body.02">
                Asking{NBSP}
                {formatSatAmount(ready.askSats)}
              </styled.p>
            ) : (
              <styled.p textStyle="body.02" color="ink.text-subdued">
                No active ask. You can still bid.
              </styled.p>
            )}
            {sellerPaymentAddress === null ? (
              <styled.p textStyle="body.02" color="ink.text-subdued">
                No seller payment address on this cat. Paste the seller's full ask link to bid.
              </styled.p>
            ) : null}
          </Flex>
        ) : null}

        {canBid && ready && sellerPaymentAddress ? (
          <Formik
            initialValues={initialValues}
            enableReinitialize
            onSubmit={(values, { setSubmitting }) => {
              const result = validateAndCoerceBuyForm({
                values,
                catId: ready.catId,
                catNumber: ready.catNumber,
                sellerPaymentAddress,
              });
              if (!result.ok) {
                setGlobalError('Please fix the highlighted fields.');
                // A refused submit leaves the form open: the button works again.
                setSubmitting(false);
                return;
              }
              setGlobalError(null);
              void navigate(RouteUrls.Cat21BuyConfirm, {
                state: { intent: result.intent, madeFor, madeIn: currentPageLoad() },
              });
            }}
          >
            {({ handleChange, handleSubmit, values }) => {
              const validation = validateAndCoerceBuyForm({
                values,
                catId: ready.catId,
                catNumber: ready.catNumber,
                sellerPaymentAddress,
              });
              const fieldErrors = shownFieldErrors(validation, globalError !== null);

              return (
                <Form data-testid="cat21-buy-form">
                  <Flex direction="column" gap="space.04">
                    <Cat21FormField
                      label="Your bid (sat)"
                      name="bidSats"
                      value={values.bidSats}
                      onChange={handleChange}
                      error={fieldErrors?.bidSats}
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
                    <Flex gap="space.03" pt="space.05">
                      <Button
                        variant="outline"
                        fullWidth
                        type="button"
                        onClick={() => {
                          void navigate(-1);
                        }}
                      >
                        Cancel
                      </Button>
                      <Button
                        variant="solid"
                        fullWidth
                        type="button"
                        onClick={() => handleSubmit()}
                        data-testid="cat21-buy-form-submit"
                      >
                        Review bid
                      </Button>
                    </Flex>
                  </Flex>
                </Form>
              );
            }}
          </Formik>
        ) : null}
      </Flex>
    </Content>
  );
}
