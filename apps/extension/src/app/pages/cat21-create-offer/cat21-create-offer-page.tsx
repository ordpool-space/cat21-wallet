import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

import { Form, Formik } from 'formik';
import { Flex, styled } from 'leather-styles/jsx';
import { formatSatAmount } from 'ordpool-sdk/core';

import { Button } from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';

import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useNativeSegwitAccountIndexAddressIndexZero } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';

import { Cat21FormField } from '../cat21-shared/cat21-form-field';
import {
  type Cat21CreateOfferFormValues,
  DEFAULT_CREATE_OFFER_FORM_VALUES,
  ownPayoutError,
  validateAndCoerceCreateOfferForm,
} from './cat21-create-offer-form.helper';
import { useCat21ListingFor } from './use-cat21-listing';

/**
 * Manual Create-Offer form (iter 13e). Standalone form-only page;
 * routes through `Cat21CreateOfferConfirm` with the intent in
 * `location.state.intent`. Reads the optional pre-fill
 * `location.state.prefilledCatId` so per-cat action buttons can deep-link
 * with the cat filled in. The payout is always the account's own payment
 * address, the only one a listing may pay; a `prefilledPaymentAddress` in
 * the state is that same address and not read.
 *
 * Note: this flow does NOT broadcast a Bitcoin tx; it emits a
 * structured listing the user / agent publishes off-chain. The
 * SDK's `createOffer` RPC returns `{ kind: 'listing', listing }`
 * and the confirm route shows the listing details.
 */
export function Cat21CreateOfferPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const state =
    (location.state as {
      prefilledCatId?: string;
      prefilledPaymentAddress?: string;
    } | null) ?? {};
  const [globalError, setGlobalError] = useState<string | null>(null);
  // The listing's payout: this account's payment address, the only one the
  // wallet settles a sale to. The hook answers undefined until the account's
  // native segwit key is derived, its type notwithstanding.
  const derivedPaymentAddress: unknown =
    useNativeSegwitAccountIndexAddressIndexZero(useCurrentAccountId());
  const ownPaymentAddress = typeof derivedPaymentAddress === 'string' ? derivedPaymentAddress : '';

  // Deep-linked from the cat list ("List for sale" on a specific cat)
  // → prefilledCatId. Look up any existing Bazaar listing for it so we
  // can show "already listed for X" + an Unlist button, driven off the
  // stable prefill (not the live form field, which would re-query per
  // keystroke and pull a hook into Formik's render prop).
  const listing = useCat21ListingFor(state.prefilledCatId ?? '');

  const initialValues: Cat21CreateOfferFormValues = {
    ...DEFAULT_CREATE_OFFER_FORM_VALUES,
    catId: state.prefilledCatId ?? '',
    paymentAddress: ownPaymentAddress,
  };

  if (ownPaymentAddress === '') {
    return (
      <Content>
        <styled.p textStyle="body.02" px="space.05" data-testid="cat21-create-offer-no-address">
          This account has no payment address yet. Open the wallet&apos;s receive screen once, then
          come back to list a cat.
        </styled.p>
      </Content>
    );
  }

  return (
    <Formik
      // A new account starts the form again with its own payment address.
      key={ownPaymentAddress}
      initialValues={initialValues}
      onSubmit={(values, { setSubmitting }) => {
        const result = validateAndCoerceCreateOfferForm(values);
        if (!result.ok || ownPayoutError(values.paymentAddress, ownPaymentAddress)) {
          setGlobalError('Please fix the highlighted fields.');
          // A refused submit leaves the form open: the button works again.
          setSubmitting(false);
          return;
        }
        setGlobalError(null);
        void navigate(RouteUrls.Cat21CreateOfferConfirm, { state: { intent: result.intent } });
      }}
    >
      {({ handleChange, handleSubmit, values, isSubmitting }) => {
        const validation = validateAndCoerceCreateOfferForm(values);
        const fieldErrors = validation.ok ? null : validation.errors;
        const payoutError =
          fieldErrors?.paymentAddress ?? ownPayoutError(values.paymentAddress, ownPaymentAddress);

        return (
          <Content>
            <Flex direction="column" gap="space.05" px="space.05">
              <styled.h1 textStyle="heading.03">List a CAT-21 for sale</styled.h1>
              <styled.p textStyle="body.02">
                Set an asking price and publish this cat to the CAT-21 Bazaar. Buyers browse the
                orderbook and can purchase it at your price. You can change the price by listing
                again, or take it down any time.
              </styled.p>
              {listing.view.step === 'listed' ? (
                <Flex
                  direction="column"
                  gap="space.02"
                  p="space.04"
                  bg="ink.background-secondary"
                  borderRadius="sm"
                  data-testid="cat21-already-listed"
                >
                  <styled.p textStyle="label.02">
                    Currently listed for {formatSatAmount(listing.view.askSats)}
                  </styled.p>
                  <Button
                    variant="outline"
                    fullWidth
                    type="button"
                    onClick={() => listing.unlist()}
                    data-testid="cat21-unlist"
                  >
                    Unlist
                  </Button>
                </Flex>
              ) : null}
              {listing.view.step === 'unlisting' ? (
                <styled.p textStyle="body.02" color="ink.text-subdued">
                  Taking the listing down…
                </styled.p>
              ) : null}
              {listing.view.step === 'unlisted' ? (
                <styled.p textStyle="body.02" data-testid="cat21-unlisted">
                  Listing removed.
                </styled.p>
              ) : null}
              <Form data-testid="cat21-create-offer-form">
                <Flex direction="column" gap="space.04">
                  <Cat21FormField
                    label="Cat ID (inscription id)"
                    name="catId"
                    value={values.catId}
                    onChange={handleChange}
                    error={fieldErrors?.catId}
                  />
                  <Cat21FormField
                    label="Asking price (sat)"
                    name="priceSats"
                    type="number"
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
                    data-testid="cat21-create-offer-payout-hint"
                  >
                    The price is paid to this wallet&apos;s payment address. This wallet can only
                    complete a sale that pays it there.
                  </styled.p>
                  {/* Shown while a field still has an error, so a fixed form reads clean. */}
                  {globalError && (fieldErrors || payoutError) ? (
                    <ErrorLabel>{globalError}</ErrorLabel>
                  ) : null}
                </Flex>
              </Form>
              <Flex gap="space.03" pt="space.05">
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
                  data-testid="cat21-create-offer-form-submit"
                >
                  Review
                </Button>
              </Flex>
            </Flex>
          </Content>
        );
      }}
    </Formik>
  );
}
