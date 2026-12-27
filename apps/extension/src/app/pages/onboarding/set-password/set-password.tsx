import { useCallback, useEffect, useRef, useState } from 'react';
// HACK -- Cat21: Navigate, see `isReady`.
import { Navigate, useNavigate } from 'react-router';

import { OnboardingSelectors } from '@tests/selectors/onboarding.selectors';
import { Form, Formik } from 'formik';
import { Stack } from 'leather-styles/jsx';
import { debounce } from 'ts-debounce';
import * as yup from 'yup';

import { Button } from '@leather.io/ui';
import { isUndefined } from '@leather.io/utils';

// HACK -- Cat21: see `failure`.
import { logger } from '@shared/logger';
import { RouteUrls } from '@shared/route-urls';
// HACK -- Cat21: see `isOnlyHere`.
import { StoredWalletError } from '@shared/storage/wallet-of-window';
import { analytics } from '@shared/utils/analytics';

import { useFinishAuthRequest } from '@app/common/authentication/use-finish-auth-request';
// HACK -- Cat21: see `isReady`.
import { isBackedUp } from '@app/common/backed-up-key';
import { useOnboardingState } from '@app/common/hooks/auth/use-onboarding-state';
import { useKeyActions } from '@app/common/hooks/use-key-actions';
// HACK -- Cat21: see `goOn`.
import { openPath } from '@app/common/open-page';
// HACK -- Cat21: see `failure`.
import { usePhraseOnScreen } from '@app/common/phrase-on-screen';
import { forgetPhraseToRestore, phraseToRestore } from '@app/common/phrase-to-restore';
import {
  blankPasswordValidation,
  validatePassword,
} from '@app/common/validation/validate-password';
import { canSaveAgain, phraseOnlyHereText, saveFailedText } from '@app/common/wallet-change-texts';
import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import { Header } from '@app/components/layout/headers/header';
import { HeaderBackButton } from '@app/components/layout/headers/header-back-button';
import { HeaderGrid, HeaderGridRightCol } from '@app/components/layout/headers/header-grid';
import {
  DescriptionColumn,
  TwoColumnLayout,
} from '@app/components/layout/layouts/two-column.layout';
import { WalletName } from '@app/components/wallet-name';
// HACK -- Cat21: see `isOnlyHere`.
import { UnstoredSecretKey } from '@app/features/container/unstored-secret-key';
import { useStacksAccounts } from '@app/store/accounts/blockchain/stacks/stacks-account.hooks';
// HACK -- Cat21: see `failure`.
import { useActiveWalletSecretKey } from '@app/store/in-memory-key/in-memory-key.selectors';

import { PasswordField } from './components/password-field';
// HACK -- Cat21: see `failure`.
import { UnsavedSecretKey } from './components/unsaved-secret-key';

interface SetPasswordFormValues {
  password: string;
  confirmPassword: string;
}
const setPasswordFormValues: SetPasswordFormValues = { password: '', confirmPassword: '' };

export function SetPasswordPage() {
  const [loading, setLoading] = useState(false);
  const [strengthResult, setStrengthResult] = useState(blankPasswordValidation);
  const stacksAccounts = useStacksAccounts();
  const { setPassword } = useKeyActions();
  const finishSignIn = useFinishAuthRequest();
  const navigate = useNavigate();
  // HACK -- Cat21: what keeps the wallet from being stored. After a final one no try can help.
  const [failure, setFailure] = useState<{ error: unknown; isFinal: boolean } | null>(null);
  // HACK -- Cat21: from the first try that did not store the Secret Key until one did.
  const [isKeyNeeded, setIsKeyNeeded] = useState(false);
  const secretKey = useActiveWalletSecretKey();
  /* HACK -- Cat21: the page stores and shows the words it opened with. It opens for words the
     backup button was pressed for, or that a person entered. */
  const [openedWith] = useState(() => phraseToRestore()?.secretKey ?? secretKey);
  const [isReady] = useState(() => phraseToRestore() !== null || isBackedUp(secretKey));

  // HACK -- Cat21: a Secret Key that is not stored yet.
  usePhraseOnScreen('unsaved', !!openedWith);
  // HACK -- Cat21: this window can't store it any more, and no other place has it.
  const wordsOnlyHere =
    failure !== null &&
    failure.error instanceof StoredWalletError &&
    failure.error.refusal === 'changed'
      ? openedWith
      : null;
  const isOnlyHere = !!wordsOnlyHere;
  usePhraseOnScreen('told', isOnlyHere);

  /* HACK -- Cat21: whoever leaves this page before the wallet begins to be stored has decided
     nothing, and the entered Secret Key goes with it. */
  const isShown = useRef(true);
  useEffect(() => {
    isShown.current = true;
    return () => {
      isShown.current = false;
      forgetPhraseToRestore();
    };
  }, []);
  const { decodedAuthRequest } = useOnboardingState();

  /* HACK -- Cat21: two steps, since a wallet is stored once the first one ends, whatever the
     second one does. Upstream:
  const submit = useCallback(
    async (password: string) => {
      await setPassword(password);
  */
  const save = useCallback(
    (password: string) =>
      setPassword(password, {
        secretKey: phraseToRestore()?.secretKey ?? openedWith ?? '',
        isShown: () => isShown.current,
      }),
    [setPassword, openedWith]
  );
  const goOn = useCallback(async () => {
    if (decodedAuthRequest) {
      if (!stacksAccounts) return;

      if (stacksAccounts && stacksAccounts.length > 1) {
        void navigate(RouteUrls.ChooseAccount);
      } else {
        await finishSignIn(0);
      }
      /* HACK -- Cat21: the gate of this page leads to Home as soon as the wallet is stored. What a
         person opens from there stays open. Upstream:
    } else {
      */
    } else if (openPath() === RouteUrls.SetPassword || openPath() === RouteUrls.Home) {
      void navigate(RouteUrls.Home, { replace: true, state: { fromOnboarding: true } });
    }
  }, [decodedAuthRequest, stacksAccounts, navigate, finishSignIn]);

  const onSubmit = useCallback(
    async ({ password }: SetPasswordFormValues) => {
      if (!password) return;
      setLoading(true);
      if (strengthResult.meetsAllStrengthRequirements) {
        analytics.track('submit_valid_password');
        /* HACK -- Cat21: a wallet that was not stored is told, and the page stays. Upstream:
        await submit(password);
        return;
        */
        setFailure(null);
        try {
          await save(password);
          setIsKeyNeeded(false);
        } catch (error) {
          // Not the text of the error: it can name what it failed on.
          logger.error('The wallet was not saved', {
            error: error instanceof Error ? error.name : typeof error,
          });
          setIsKeyNeeded(true);
          setFailure({
            error,
            isFinal: !canSaveAgain(error),
          });
          setLoading(false);
          return;
        }
        try {
          await goOn();
        } catch (error) {
          logger.error('The page after a saved wallet did not open', {
            error: error instanceof Error ? error.name : typeof error,
          });
          void navigate(RouteUrls.Home, { replace: true });
        }
        return;
      }
      setLoading(false);
    },
    [strengthResult, save, goOn, navigate]
  );

  const validationSchema = yup.object({
    password: yup
      .string()
      .required()
      .test({
        message: 'Weak',
        test: debounce((value: unknown) => {
          if (isUndefined(value)) {
            setStrengthResult(blankPasswordValidation);
            return false;
          }
          if (typeof value !== 'string') return false;
          const result = validatePassword(value);
          setStrengthResult(result);
          if (!result.meetsAllStrengthRequirements) {
            analytics.track('submit_invalid_password');
          }
          return result.meetsAllStrengthRequirements;
        }, 60) as unknown as yup.TestFunction<any, any>,
      }),
  });
  // HACK -- Cat21: see `isReady`.
  if (!isReady) return <Navigate to={RouteUrls.BackUpSecretKey} replace />;

  return (
    <>
      <Header px="space.04">
        {/* HACK -- Cat21: this wallet's name beside the way back. */}
        <HeaderGrid
          leftCol={<HeaderBackButton />}
          rightCol={
            <HeaderGridRightCol>
              <WalletName />
            </HeaderGridRightCol>
          }
        />
      </Header>
      <Content>
        <Formik
          initialValues={setPasswordFormValues}
          onSubmit={onSubmit}
          validationSchema={validationSchema}
          validateOnBlur
          validateOnMount
          validateOnChange
        >
          {({ dirty, isSubmitting, isValid }) => (
            <Form>
              <TwoColumnLayout
                leftColumn={
                  <DescriptionColumn
                    title="Set a password"
                    description="Your password protects your Secret Key on this device only. To access your wallet on another device, you'll need just your Secret Key."
                  />
                }
                rightColumn={
                  <Stack
                    p="space.05"
                    gap="space.04"
                    bg="ink.background-primary"
                    border="default"
                    borderRadius="lg"
                    width="100%"
                    minWidth={['100%', null, '400px', 'twoColumnPageWidth']}
                    flex="1"
                  >
                    <PasswordField strengthResult={strengthResult} isDisabled={loading} />
                    {/* HACK -- Cat21: with the Secret Key of a wallet that may not be stored. */}
                    {failure !== null && (
                      <ErrorLabel role="alert">
                        {isOnlyHere
                          ? phraseOnlyHereText
                          : saveFailedText(failure.error, phraseToRestore())}
                      </ErrorLabel>
                    )}
                    {wordsOnlyHere && <UnstoredSecretKey secretKey={wordsOnlyHere} />}
                    {!isOnlyHere && isKeyNeeded && openedWith && phraseToRestore() === null && (
                      <UnsavedSecretKey secretKey={openedWith} />
                    )}
                    <Button
                      data-testid={OnboardingSelectors.SetPasswordBtn}
                      disabled={loading || failure?.isFinal || !(dirty && isValid)}
                      aria-busy={loading || isSubmitting}
                      mt="space.05"
                      type="submit"
                    >
                      Continue
                    </Button>
                  </Stack>
                }
              />
            </Form>
          )}
        </Formik>
      </Content>
    </>
  );
}
