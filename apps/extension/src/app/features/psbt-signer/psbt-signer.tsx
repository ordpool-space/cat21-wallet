import { type ReactNode, useMemo } from 'react';
import { Navigate, useNavigate } from 'react-router';

import { PsbtSelectors } from '@tests/selectors/requests.selectors';

import { getPsbtTxInputs, getPsbtTxOutputs } from '@leather.io/bitcoin';
import { Button } from '@leather.io/ui';
import { isError } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';

import { SignPsbtArgs } from '@app/common/psbt/requests';
import { ButtonRow, Card } from '@app/components/layout';
import { PopupHeader } from '@app/features/container/headers/popup.header';
// HACK -- Cat21: names what each signed input carries, from the coin scan.
import {
  PsbtSignedInputsContent,
  inputsTheWalletNames,
  useIsCheckingNamedInputs,
} from '@app/features/plain-send-coins/psbt-signed-inputs-content';
import { useBreakOnNonCompliantEntity } from '@app/query/common/compliance-checker/compliance-checker.query';
import { useOnOriginTabClose } from '@app/routes/hooks/use-on-tab-closed';
import { useCurrentAccountNativeSegwitIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';

import * as Psbt from './components';
import { useDescriptorPsbtDetails } from './hooks/use-descriptor-psbt-details';
import { usePsbtDetails } from './hooks/use-psbt-details';
import { usePsbtSigner } from './hooks/use-psbt-signer';
import { usePsbtSigningReview } from './hooks/use-psbt-signing-review';
import { useRunOnce } from './hooks/use-run-once';
import { useTellRefusal } from './hooks/use-tell-refusal';
import { PsbtRefusal, PsbtRequestNetwork } from './psbt-request-network';
import { PsbtSignerContext, PsbtSignerProvider } from './psbt-signer.context';

interface PsbtSignerProps {
  /* HACK -- Cat21: the sighash types the request may use besides the default ones. */
  allowedSighash: number[] | undefined;
  banner?: ReactNode;
  descriptor?: string;
  indexesToSign?: number[];
  isBroadcasting?: boolean;
  name?: string;
  origin: string;
  /* HACK -- Cat21: told whether the dialog refuses the request. Upstream: onCancel(): void; */
  onCancel(dialog: { isRefused: boolean }): unknown;
  /** HACK -- Cat21: told when the dialog starts or stops refusing the request. */
  onRefusalShown?(isRefused: boolean): void;
  /* HACK -- Cat21: settles when the request is answered, so Confirm is busy until then. Upstream:
  onSignPsbt({ addressNativeSegwitTotal, addressTaprootTotal, fee, inputs }: SignPsbtArgs): void; */
  onSignPsbt(args: SignPsbtArgs): Promise<unknown>;
  psbtHex: string;
  /** HACK -- Cat21: why the request takes no approval any more; it is read as the page loads. */
  requestEnd?: { isReading: boolean; reason: string | null };
  willBroadcast?: boolean;
}

/* HACK -- Cat21: a PSBT the library does not decode ends on the error page with
 * its reason; the dialog itself starts from a decoded one. Upstream exports the
 * dialog below as `PsbtSigner`. */
export function PsbtSigner(props: PsbtSignerProps) {
  const { onRefusalShown, psbtHex } = props;
  const { getPsbtAsTransaction } = usePsbtSigner();
  const decodeError = useMemo(() => {
    try {
      getPsbtAsTransaction(psbtHex);
      return null;
    } catch (e) {
      return isError(e) ? e.message : 'The PSBT cannot be read.';
    }
  }, [getPsbtAsTransaction, psbtHex]);
  useTellRefusal(decodeError !== null, onRefusalShown);
  if (decodeError !== null) {
    return (
      <Navigate
        replace
        to={RouteUrls.RequestError}
        state={{ message: decodeError, title: 'Failed request' }}
      />
    );
  }
  return <PsbtSignerDialog {...props} />;
}

function PsbtSignerDialog(props: PsbtSignerProps) {
  const {
    allowedSighash,
    banner,
    descriptor,
    indexesToSign,
    isBroadcasting,
    name,
    origin,
    onCancel,
    onRefusalShown,
    onSignPsbt,
    psbtHex,
    requestEnd = { isReading: false, reason: null },
    willBroadcast,
  } = props;
  const navigate = useNavigate();
  const { address: addressNativeSegwit } = useCurrentAccountNativeSegwitIndexZeroPayer();
  const { address: addressTaproot } = useCurrentAccountTaprootIndexZeroPayer();
  const { getRawPsbt, getPsbtAsTransaction } = usePsbtSigner();

  // HACK -- Cat21: busy from the click until the request is answered.
  const signing = useRunOnce();

  useOnOriginTabClose(() => closeWindow());

  const psbtRaw = useMemo(() => {
    try {
      return getRawPsbt(psbtHex);
    } catch (e) {
      void navigate(RouteUrls.RequestError, {
        // HACK -- Cat21: the way back does not lead to the request.
        replace: true,
        state: { message: isError(e) ? e.message : '', title: 'Failed request' },
      });
      return;
    }
  }, [getRawPsbt, navigate, psbtHex]);

  const psbtTx = useMemo(() => getPsbtAsTransaction(psbtHex), [getPsbtAsTransaction, psbtHex]);
  const psbtTxInputs = useMemo(() => getPsbtTxInputs(psbtTx), [psbtTx]);
  const psbtTxOutputs = useMemo(() => getPsbtTxOutputs(psbtTx), [psbtTx]);

  const {
    addressNativeSegwitTotal,
    addressTaprootTotal,
    fee,
    isPsbtMutable,
    psbtInputs,
    psbtOutputs,
    shouldDefaultToAdvancedView,
  } = usePsbtDetails({
    inputs: psbtTxInputs,
    indexesToSign,
    outputs: psbtTxOutputs,
  });

  const descriptorDetails = useDescriptorPsbtDetails(psbtHex, descriptor ?? '');

  // HACK -- Cat21: what the wallet will sign, and what the network says about it.
  const review = usePsbtSigningReview({
    inputs: psbtTxInputs,
    allowedSighash,
    indexesToSign,
    descriptorIndexes: descriptor ? (descriptorDetails?.signedInputIndexes ?? []) : undefined,
  });
  const namedInputs = inputsTheWalletNames(psbtInputs, {
    signedInputIndexes: descriptorDetails?.signedInputIndexes ?? [],
    ownAddresses: [addressNativeSegwit, addressTaproot],
    ownInputs: review.ownInputs,
  });
  const isCheckingNamedInputs = useIsCheckingNamedInputs(namedInputs);
  const isRefused = review.refusal !== null;
  useTellRefusal(isRefused, onRefusalShown);

  useBreakOnNonCompliantEntity(psbtOutputs.map(output => output.address ?? ''));

  const psbtSignerContext: PsbtSignerContext = {
    addressNativeSegwit,
    addressTaproot,
    addressNativeSegwitTotal,
    addressTaprootTotal,
    fee,
    isPsbtMutable,
    psbtInputs,
    psbtOutputs,
    shouldDefaultToAdvancedView,
  };

  async function onConfirm() {
    await signing.run(() =>
      onSignPsbt({
        addressNativeSegwitTotal,
        addressTaprootTotal,
        fee,
        inputs: psbtTxInputs,
        // HACK -- Cat21: the coins of this dialog, for the signer.
        approvedCoins: review.approvedCoins,
      })
    );
  }

  if (shouldDefaultToAdvancedView && psbtRaw) return <Psbt.PsbtRequestRaw psbt={psbtRaw} />;

  return (
    <PsbtSignerProvider value={psbtSignerContext}>
      {/* HACK -- Cat21: the account stays the one that signs. Upstream:
      <PopupHeader showSwitchAccount balance="all" /> */}
      <PopupHeader
        showSwitchAccount
        balance="all"
        isSwitchAccountOff={signing.isRunning || isBroadcasting}
      />
      {banner}
      <Card
        dataTestId={PsbtSelectors.PsbtSignerCard}
        contentStyle={{
          maxHeight: '80vh',
        }}
        overflow="hidden"
        footerBorder
        footer={
          <ButtonRow flexDirection="row">
            {/* HACK -- Cat21: stable testids so the ordpool regtest specs target
                the signPsbt Deny/Confirm buttons by id, not a role+name regex. */}
            <Button
              flexGrow={1}
              // HACK -- Cat21: nothing to cancel once the signing started: the signature
              // may be made and the transaction sent. Upstream: onClick={onCancel}
              onClick={() => {
                if (!signing.isStarted()) onCancel({ isRefused });
              }}
              disabled={signing.isRunning || isBroadcasting || requestEnd.isReading}
              variant="outline"
              data-testid="sign-psbt-deny-button"
            >
              Cancel
            </Button>
            <Button
              flexGrow={1}
              // HACK -- Cat21: upstream: aria-busy={isBroadcasting}
              aria-busy={signing.isRunning || isBroadcasting}
              data-testid="sign-psbt-confirm-button"
              // HACK -- Cat21: live once every coin is checked and nothing refuses the
              // request; a busy button is disabled by itself. Upstream has no `disabled` and:
              // onClick={() =>
              //   onSignPsbt({ addressNativeSegwitTotal, addressTaprootTotal, fee, inputs: psbtTxInputs })
              // }
              disabled={
                isRefused ||
                requestEnd.isReading ||
                requestEnd.reason !== null ||
                review.coins.isReading ||
                isCheckingNamedInputs
              }
              onClick={onConfirm}
            >
              Confirm
            </Button>
          </ButtonRow>
        }
      >
        <Psbt.PsbtRequestHeader name={name} origin={origin} />
        {/* HACK -- Cat21: the network, when it is not mainnet, and why nothing can be signed. */}
        <PsbtRequestNetwork />
        <PsbtRefusal
          reason={requestEnd.reason ?? review.refusal}
          onReadAgain={
            review.canReadAgain && requestEnd.reason === null ? review.coins.readAgain : undefined
          }
          isReadingAgain={review.coins.isReadingAgain}
        />
        <Psbt.PsbtRequestDetailsLayout>
          {isPsbtMutable || descriptorDetails?.hasDisallowedSighash ? (
            <Psbt.PsbtRequestSighashWarningLabel origin={origin} />
          ) : null}
          <Psbt.PsbtRequestDetailsHeader />
          {descriptor ? (
            <Psbt.PsbtDescriptorPolicy
              descriptor={descriptor}
              details={descriptorDetails}
              willBroadcast={willBroadcast}
            />
          ) : (
            <Psbt.PsbtInputsOutputsTotals />
          )}
          {/* HACK -- Cat21: what each input the wallet signs carries, always
              shown, with or without broadcast; it names and does not block. */}
          <PsbtSignedInputsContent inputs={namedInputs} coins={review.coins} />
          <Psbt.PsbtInputsAndOutputs />
          {psbtRaw ? <Psbt.PsbtRequestRaw psbt={psbtRaw} /> : null}
          {/* HACK -- Cat21: a figure only when every coin is known, because the amounts
              of all inputs make the fee. Upstream: <Psbt.PsbtRequestFee fee={fee} /> */}
          {review.fee === 'known' ? <Psbt.PsbtRequestFee fee={fee} /> : null}
          {review.fee === 'reading' || review.fee === 'coin-unknown' ? (
            <Psbt.PsbtUnknownFee isReading={review.fee === 'reading'} />
          ) : null}
        </Psbt.PsbtRequestDetailsLayout>
      </Card>
    </PsbtSignerProvider>
  );
}
