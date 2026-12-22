import { type ReactNode, useMemo, useRef, useState } from 'react';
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
  onCancel(): void;
  /* HACK -- Cat21: settles when the request is answered, so Confirm is busy until then. Upstream:
  onSignPsbt({ addressNativeSegwitTotal, addressTaprootTotal, fee, inputs }: SignPsbtArgs): void; */
  onSignPsbt(args: SignPsbtArgs): Promise<unknown>;
  psbtHex: string;
  willBroadcast?: boolean;
}

/* HACK -- Cat21: a PSBT the library does not decode ends on the error page with
 * its reason; the dialog itself starts from a decoded one. Upstream exports the
 * dialog below as `PsbtSigner`. */
export function PsbtSigner(props: PsbtSignerProps) {
  const { psbtHex } = props;
  const { getPsbtAsTransaction } = usePsbtSigner();
  const decodeError = useMemo(() => {
    try {
      getPsbtAsTransaction(psbtHex);
      return null;
    } catch (e) {
      return isError(e) ? e.message : 'The PSBT cannot be read.';
    }
  }, [getPsbtAsTransaction, psbtHex]);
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
    onSignPsbt,
    psbtHex,
    willBroadcast,
  } = props;
  const navigate = useNavigate();
  const { address: addressNativeSegwit } = useCurrentAccountNativeSegwitIndexZeroPayer();
  const { address: addressTaproot } = useCurrentAccountTaprootIndexZeroPayer();
  const { getRawPsbt, getPsbtAsTransaction } = usePsbtSigner();

  // HACK -- Cat21: busy from the click until the request is answered; the ref
  // holds within one render, where two clicks see the same state.
  const [isSigning, setIsSigning] = useState(false);
  const signingStarted = useRef(false);

  useOnOriginTabClose(() => closeWindow());

  const psbtRaw = useMemo(() => {
    try {
      return getRawPsbt(psbtHex);
    } catch (e) {
      void navigate(RouteUrls.RequestError, {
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
    if (signingStarted.current) return;
    signingStarted.current = true;
    setIsSigning(true);
    try {
      await onSignPsbt({
        addressNativeSegwitTotal,
        addressTaprootTotal,
        fee,
        inputs: psbtTxInputs,
        // HACK -- Cat21: the coins of this dialog, for the signer.
        approvedCoins: review.approvedCoins,
      });
    } finally {
      signingStarted.current = false;
      setIsSigning(false);
    }
  }

  if (shouldDefaultToAdvancedView && psbtRaw) return <Psbt.PsbtRequestRaw psbt={psbtRaw} />;

  return (
    <PsbtSignerProvider value={psbtSignerContext}>
      <PopupHeader showSwitchAccount balance="all" />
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
              onClick={onCancel}
              variant="outline"
              data-testid="sign-psbt-deny-button"
            >
              Cancel
            </Button>
            <Button
              flexGrow={1}
              // HACK -- Cat21: upstream: aria-busy={isBroadcasting}
              aria-busy={isSigning || isBroadcasting}
              data-testid="sign-psbt-confirm-button"
              // HACK -- Cat21: live once every coin is checked, nothing refuses the
              // request and no signature is under way. Upstream has no `disabled` and:
              // onClick={() =>
              //   onSignPsbt({ addressNativeSegwitTotal, addressTaprootTotal, fee, inputs: psbtTxInputs })
              // }
              disabled={
                review.refusal !== null ||
                review.coins.isReading ||
                isCheckingNamedInputs ||
                isSigning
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
          reason={review.refusal}
          onReadAgain={review.canReadAgain ? review.coins.readAgain : undefined}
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
