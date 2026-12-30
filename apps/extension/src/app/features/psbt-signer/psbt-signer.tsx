import { type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router';

import { PsbtSelectors } from '@tests/selectors/requests.selectors';
import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Box, styled } from 'leather-styles/jsx';
import { type AssetConsent, consentGiven } from 'ordpool-sdk/core';

import { getPsbtTxInputs, getPsbtTxOutputs } from '@leather.io/bitcoin';
import { Button, Callout } from '@leather.io/ui';
import { isError } from '@leather.io/utils';

import { RouteUrls } from '@shared/route-urls';
import { closeWindow } from '@shared/utils';

import { satsOf } from '@app/common/currency-formatter';
import { SignPsbtArgs } from '@app/common/psbt/requests';
// HACK -- Cat21: an earlier transaction may have been sent.
import { EarlierTryNotice } from '@app/components/earlier-try-notice';
import { ButtonRow, Card } from '@app/components/layout';
import { PopupHeader } from '@app/features/container/headers/popup.header';
// HACK -- Cat21: names what each signed input carries, from the coin scan.
import {
  PsbtSignedInputsContent,
  inputsTheWalletNames,
  useNamedContents,
} from '@app/features/plain-send-coins/psbt-signed-inputs-content';
import { ApproveButton } from '@app/features/shown-fee/approve-button';
import { EndOfShown, scrollToSee } from '@app/features/shown-fee/end-of-shown';
import { textOfShown } from '@app/features/shown-fee/text-of-shown';
import { useSeen } from '@app/features/shown-fee/use-seen';
import { useEarlierTries } from '@app/query/bitcoin/transaction/use-earlier-tries';
import { useBreakOnNonCompliantEntity } from '@app/query/common/compliance-checker/compliance-checker.query';
import { useOnOriginTabClose } from '@app/routes/hooks/use-on-tab-closed';
import { useCurrentAccountNativeSegwitIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootIndexZeroPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';

import * as Psbt from './components';
import { useDescriptorPsbtDetails } from './hooks/use-descriptor-psbt-details';
import { useIsInDescriptor } from './hooks/use-is-in-descriptor';
import { usePsbtDetails } from './hooks/use-psbt-details';
import { usePsbtSigner } from './hooks/use-psbt-signer';
import { usePsbtSigningReview } from './hooks/use-psbt-signing-review';
import { useReadBeforeSigning } from './hooks/use-read-before-signing';
import { useRunOnce } from './hooks/use-run-once';
import { useTellRefusal } from './hooks/use-tell-refusal';
import { PsbtRefusal, PsbtRequestNetwork } from './psbt-request-network';
import { PsbtSignerContext, PsbtSignerProvider } from './psbt-signer.context';
import { readSpentCoin } from './psbt-signing-plan';
import { sentAmounts } from './sent-amounts';
import { unknownFeeCopy } from './unknown-fee';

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
  // HACK -- Cat21: the reads for an unchecked fee come before the signing, and Cancel ends them.
  const feeRead = useReadBeforeSigning();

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

  const { fee, psbtInputs, psbtOutputs, shouldDefaultToAdvancedView } = usePsbtDetails({
    inputs: psbtTxInputs,
    indexesToSign,
    outputs: psbtTxOutputs,
  });

  const descriptorDetails = useDescriptorPsbtDetails(psbtHex, descriptor ?? '');
  // HACK -- Cat21: the amounts of the policy come from the coins the request describes. Without
  // the data of one, without a coin of the policy, or with a coin that two inputs spend, a sum
  // of them says something wrong.
  const isPolicyDescribed = useMemo(() => {
    const outpoints = psbtTxInputs.flatMap(input => {
      const read = readSpentCoin(input);
      return 'coin' in read ? [read.coin.outpoint] : [];
    });
    return (
      descriptorDetails?.signedInputIndexes.length !== 0 &&
      new Set(outpoints).size === psbtTxInputs.length
    );
  }, [descriptorDetails, psbtTxInputs]);

  // HACK -- Cat21: what the wallet will sign, and what the network says about it.
  const ownAddresses = [addressNativeSegwit, addressTaproot];
  const isInDescriptor = useIsInDescriptor(descriptor);
  const review = usePsbtSigningReview({
    psbtHex,
    tx: psbtTx,
    inputs: psbtTxInputs,
    outputs: psbtTxOutputs,
    ownAddresses,
    isInDescriptor,
    allowedSighash,
    indexesToSign,
    descriptorIndexes: descriptor ? (descriptorDetails?.signedInputIndexes ?? []) : undefined,
    willBroadcast: willBroadcast ?? false,
  });
  const namedInputs = inputsTheWalletNames(psbtInputs, {
    signedInputIndexes: descriptorDetails?.signedInputIndexes ?? [],
    ownAddresses,
    ownInputs: review.ownInputs,
  });
  const named = useNamedContents(namedInputs, review.coins);
  // HACK -- Cat21: the wallet sends, and pays somebody an earlier transaction may have paid.
  const earlier = useEarlierTries({
    recipients: willBroadcast
      ? psbtOutputs
          .map(({ address }) => address ?? '')
          .filter(paid => !ownAddresses.some(own => own === paid))
      : [],
    next: 'signature',
    isPaused: signing.isRunning || isBroadcasting === true,
  });
  const { amounts, change, highFee, unknownFee } = review.shown;
  // HACK -- Cat21: an asset that leaves the account or may leave it needs a tick of its own. A
  // tick is for one statement (its token) and dropped as soon as that is another one: the request,
  // the content, the place it goes to or an amount.
  const [consents, setConsents] = useState<AssetConsent[]>([]);
  const consentsInPlace = consents.filter(given =>
    change.assets.some(({ token }) => token === given.token)
  );
  if (consentsInPlace.length < consents.length) setConsents(consentsInPlace);
  // HACK -- Cat21: a coin nobody could check for another transaction has a box of its own.
  // So has a fee that could not be checked, unless the signatures fix
  // the one the request names. A very high one has a box too, and one tick stands for no other. A
  // tick is dropped as soon as its box is gone or is about another request, reason or amount, so it
  // does not count either when the earlier one comes back.
  const [ownConsents, setOwnConsents] = useState<AssetConsent[]>([]);
  const notCheckedToken = review.refusal === null ? review.standing.notCheckedToken : null;
  const ownBoxes = [notCheckedToken, unknownFee?.token, highFee?.token].flatMap(token =>
    token ? [{ token }] : []
  );
  function isOfOwnBox({ token }: AssetConsent) {
    return ownBoxes.some(box => box.token === token);
  }
  if (!ownConsents.every(isOfOwnBox)) setOwnConsents(ownConsents.filter(isOfOwnBox));
  const boxes = [
    ...change.assets.map(({ token }) => ({ token, given: consents })),
    ...ownBoxes.map(({ token }) => ({ token, given: ownConsents })),
  ];
  const ticked = boxes.filter(box => consentGiven(box, box.given)).map(({ token }) => token);
  const isEveryBoxTicked = ticked.length === boxes.length;
  // HACK -- Cat21: the read after Confirm found the fee or a coin it did not have, so what the
  // window says now is shown before anything is signed.
  const [isNew, setIsNew] = useState(false);
  // HACK -- Cat21: whether a box was clicked since Confirm, known before the next render.
  const isBoxClicked = useRef(false);
  const isRefused = review.refusal !== null;
  // HACK -- Cat21: Confirm waits until the end of the request was in the window, as the request is
  // now: anything else on screen starts unseen, a refusal that is gone too. What is folded is not
  // part of it, and a new fiat price is not either.
  const isReading =
    review.coins.isReading ||
    review.coins.isReadingAgain ||
    review.standing.isReading ||
    review.standing.isReadingAgain ||
    feeRead.isReading ||
    review.fastestRate.isReading ||
    review.isReadingAddresses ||
    named.isChecking ||
    earlier.isReading;
  const content = textOfShown([
    psbtHex,
    // The account on the screen is the one that signs.
    ownAddresses,
    review.refusal,
    review.standing.note,
    notCheckedToken,
    review.fee,
    review.shown,
    named.contents,
    earlier.found,
  ]);
  const { setEnd, isSeen } = useSeen(isReading ? null : content);
  const waitsFor = whatConfirmWaitsFor();
  const waitId = useId();
  useTellRefusal(isRefused, onRefusalShown);

  useBreakOnNonCompliantEntity(psbtOutputs.map(output => output.address ?? ''));

  const psbtSignerContext: PsbtSignerContext = {
    amounts,
    fee,
    psbtInputs,
    psbtOutputs,
    shouldDefaultToAdvancedView,
  };

  /**
   * What Confirm waits for, said right above it: the first of these that is not
   * done. A refusal says itself why nothing can be signed.
   */
  function whatConfirmWaitsFor() {
    if (isRefused || requestEnd.reason !== null) return null;
    if (review.isReadingAddresses) return 'Checking your addresses.';
    if (review.fastestRate.isReading) return 'Checking the present fee rate.';
    if (isReading) return 'Checking your coins.';
    if (!isSeen) return scrollToSee.request;
    if (!isEveryBoxTicked) {
      return `Tick ${boxes.length === 1 ? 'the' : 'every'} box above before you confirm.`;
    }
    return null;
  }

  /**
   * The coins of the request, or what they carry, are read again, which only a
   * press starts: what was ticked before counts for nothing, whatever comes. After
   * Confirm the ticks are the ones that were approved.
   */
  function onReadAgain(read: () => void) {
    if (signing.isStarted()) return;
    setConsents([]);
    setOwnConsents([]);
    setIsNew(false);
    read();
  }

  function onBoxClick(change: () => void) {
    isBoxClicked.current = true;
    change();
  }

  /**
   * Nothing to cancel once the signing started: the signature may be made and
   * the transaction sent. The reads before it are ended.
   */
  function onCancelClick() {
    if (!feeRead.end() && signing.isStarted()) return;
    onCancel({ isRefused });
  }

  /** HACK -- Cat21: what the page after sending names; with a descriptor it is about the policy. */
  function amountsAfterSending() {
    if (fee === null || (descriptor && !descriptorDetails)) return null;
    return sentAmounts({
      sent: descriptorDetails ? satsOf(descriptorDetails.amountLeavingPolicy) : amounts.sent,
      fee: satsOf(fee),
      isFeeKnown: review.fee === 'known',
      coins: review.spentCoins,
    });
  }

  function sign(approved: Pick<SignPsbtArgs, 'approvedCoins' | 'wait'>) {
    return onSignPsbt({
      sent: amountsAfterSending(),
      inputs: psbtTxInputs,
      // HACK -- Cat21: the coins of this dialog, for the signer.
      ...approved,
      standing: {
        ...review.standing.answer,
        unchecked:
          notCheckedToken && ticked.includes(notCheckedToken)
            ? review.standing.answer.unchecked
            : [],
      },
      shown: {
        ...review.shown,
        fastestRate: review.fastestRate.rate,
        contents: named.contents,
        ticked,
      },
    });
  }

  /**
   * Signs what is on screen. An unchecked fee that can be checked by now is shown
   * first, whatever was clicked in the meantime, and so is what a coin carries
   * that the network has by now. A request that stays as it is is not signed
   * after a click on a box.
   */
  async function onConfirm(): Promise<void> {
    setIsNew(false);
    isBoxClicked.current = false;
    await signing.run(async () => {
      if (!unknownFee) {
        await sign({ approvedCoins: review.approvedCoins });
        return;
      }
      const wait = feeRead.start();
      try {
        const { approvedCoins, hasNewCoin, isKnown } = await review.readFeeNow(wait.signal);
        if (wait.isEnded()) return;
        if (isKnown || hasNewCoin) setIsNew(true);
        else if (!isBoxClicked.current) await sign({ approvedCoins, wait });
      } finally {
        wait.over();
      }
    });
  }

  if (shouldDefaultToAdvancedView && psbtRaw) return <Psbt.PsbtRequestRaw psbt={psbtRaw} />;

  return (
    <PsbtSignerProvider value={psbtSignerContext}>
      {/* HACK -- Cat21: the account stays the one that signs. No balance, so no server hears of
          an address before "Confirm". Upstream:
      <PopupHeader showSwitchAccount balance="all" /> */}
      <PopupHeader showSwitchAccount isSwitchAccountOff={signing.isRunning || isBroadcasting} />
      {banner}
      <Card
        dataTestId={PsbtSelectors.PsbtSignerCard}
        contentStyle={{
          maxHeight: '80vh',
          // HACK -- Cat21: the arrow keys scroll it too, so all of it can be seen without a mouse.
          role: 'region',
          'aria-label': 'Transaction',
          tabIndex: 0,
        }}
        overflow="hidden"
        footerBorder
        // HACK -- Cat21: the end of the request is not behind the buttons, whatever their size.
        isFooterInFlow
        footer={
          <ButtonRow flexDirection="row" flexWrap="wrap">
            {/* HACK -- Cat21: why a click on Confirm signed nothing. */}
            {isNew && (review.fee === 'known' || review.fee === 'unknown') ? (
              <styled.p
                textStyle="caption.01"
                width="100%"
                role="status"
                data-testid={SendCryptoAssetSelectors.PsbtFeeKnownNow}
              >
                {review.fee === 'known' ? unknownFeeCopy.known : unknownFeeCopy.coinKnown}
              </styled.p>
            ) : null}
            {/* HACK -- Cat21: why Confirm waits, right above it. */}
            {waitsFor ? (
              <styled.p
                textStyle="caption.01"
                width="100%"
                id={waitId}
                data-testid={SendCryptoAssetSelectors.PsbtToRead}
              >
                {waitsFor}
              </styled.p>
            ) : null}
            {/* HACK -- Cat21: stable testids so the ordpool regtest specs target
                the signPsbt Deny/Confirm buttons by id, not a role+name regex. */}
            <Button
              flexGrow={1}
              // HACK -- Cat21: free until the signing starts. Upstream: onClick={onCancel}
              onClick={onCancelClick}
              disabled={(signing.isRunning && !feeRead.isReading) || isBroadcasting}
              variant="outline"
              data-testid="sign-psbt-deny-button"
            >
              Cancel
            </Button>
            <ApproveButton
              flexGrow={1}
              // HACK -- Cat21: upstream: aria-busy={isBroadcasting}
              aria-busy={signing.isRunning || isBroadcasting}
              aria-describedby={waitsFor ? waitId : undefined}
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
                !isEveryBoxTicked ||
                !isSeen
              }
              // HACK -- Cat21: takes a deliberate press only. A tick, a new fee and a new box start
              // the second too: the button is off until every box is ticked and while the coins are read.
              shown={content}
              onApprove={onConfirm}
            >
              Confirm
            </ApproveButton>
          </ButtonRow>
        }
      >
        <Psbt.PsbtRequestHeader name={name} origin={origin} />
        {/* HACK -- Cat21: the network, when it is not mainnet, and why nothing can be signed. */}
        <PsbtRequestNetwork />
        <PsbtRefusal
          reason={requestEnd.reason ?? review.refusal}
          onReadAgain={
            review.canReadAgain && requestEnd.reason === null
              ? () =>
                  onReadAgain(() => {
                    review.coins.readAgain();
                    review.standing.readAgain();
                  })
              : undefined
          }
          isReadingAgain={review.coins.isReadingAgain || review.standing.isReadingAgain}
        />
        <Psbt.PsbtRequestDetailsLayout>
          {/* HACK -- Cat21: what stays open after signing stands below the amounts. Upstream:
          {isPsbtMutable || descriptorDetails?.hasDisallowedSighash ? (
            <Psbt.PsbtRequestSighashWarningLabel origin={origin} />
          ) : null}
          <Psbt.PsbtRequestDetailsHeader /> */}
          <styled.h2 textStyle="heading.05">Transaction</styled.h2>
          {/* HACK -- Cat21: another transaction over the same coin may still be sent. */}
          {review.standing.note !== null && !isRefused ? (
            <Callout variant="warning" data-testid={PsbtSelectors.PsbtCoinSignedBefore}>
              {review.standing.note}
            </Callout>
          ) : null}
          {/* HACK -- Cat21: nobody could tell whether a coin is spent. */}
          {notCheckedToken ? (
            <Psbt.PsbtSpentNotChecked
              token={notCheckedToken}
              given={ownConsents}
              onChange={given => onBoxClick(() => setOwnConsents(given))}
              isOff={signing.isRunning}
              onTryAgain={() => onReadAgain(review.standing.readAgain)}
            />
          ) : null}
          {/* HACK -- Cat21: said, and not asked. */}
          {isRefused ? null : <EarlierTryNotice earlier={earlier} next="signature" />}
          {/* HACK -- Cat21: no amount, not even a folded one, of a request that is refused
              because of its coins: the site alone says it. */}
          {descriptor && isPolicyDescribed && !review.areAmountsUnproven ? (
            <Psbt.PsbtDescriptorPolicy
              descriptor={descriptor}
              details={descriptorDetails}
              willBroadcast={willBroadcast}
            />
          ) : null}
          {/* HACK -- Cat21: the coins signed for, also with a descriptor. Upstream shows the
              totals only without one. */}
          {review.areAmountsUnproven ? null : (
            <>
              <Psbt.PsbtInputsOutputsTotals />
              <Psbt.PsbtWhatCanChange
                change={change}
                given={consents}
                onChange={given => onBoxClick(() => setConsents(given))}
                isOff={signing.isRunning}
                isUnread={named.isUnread}
                onTryAgain={() => onReadAgain(named.readUnreadAgain)}
              />
            </>
          )}
          {/* HACK -- Cat21: what each input the wallet signs carries, always
          shown, with or without broadcast; it names and does not block. */}
          <PsbtSignedInputsContent
            inputs={namedInputs}
            coins={review.coins}
            onRetry={onReadAgain}
          />
          {review.areAmountsUnproven ? null : (
            <>
              <Psbt.PsbtInputsAndOutputs />
              {psbtRaw ? <Psbt.PsbtRequestRaw psbt={psbtRaw} /> : null}
            </>
          )}
          {/* HACK -- Cat21: a figure only when every coin is known, because the amounts
          of all inputs make the fee. Without a figure only what others can change is left to
          say. Upstream: <Psbt.PsbtRequestFee fee={fee} /> */}
          {review.fee === 'known' && (fee !== null || change.open !== null) ? (
            <Psbt.PsbtRequestFee fee={fee} canChange={change.open !== null} />
          ) : null}
          {review.fee === 'reading' ? <Psbt.PsbtFeeReading /> : null}
          {unknownFee ? (
            <Psbt.PsbtUnknownFee
              fee={unknownFee}
              given={ownConsents}
              onChange={given => onBoxClick(() => setOwnConsents(given))}
              isOff={signing.isRunning}
            />
          ) : null}
          {/* HACK -- Cat21: a very high fee takes a tick. */}
          {highFee ? (
            <Psbt.PsbtHighFee
              fee={highFee}
              given={ownConsents}
              onChange={given => onBoxClick(() => setOwnConsents(given))}
              isOff={signing.isRunning}
            />
          ) : null}
          {/* HACK -- Cat21: the end of the request, for useSeen. */}
          <Box position="relative">
            <Psbt.PsbtRequestAdvice />
            <EndOfShown end={setEnd} bottom={0} />
          </Box>
        </Psbt.PsbtRequestDetailsLayout>
      </Card>
    </PsbtSignerProvider>
  );
}
