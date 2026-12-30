import { type ReactNode, Suspense, useId, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';

import { Formik, type FormikProps } from 'formik';
import { Box, Flex, Stack } from 'leather-styles/jsx';
import { token } from 'leather-styles/tokens';

/* HACK -- Cat21: the dialog knows the transaction by its id (`useBtcIncreaseFee`). Upstream:
import type { BitcoinTx } from '@leather.io/models';
*/
import { Caption, Sheet, SheetHeader, Spinner } from '@leather.io/ui';
/* HACK -- Cat21: with the short id of the transaction. Upstream:
import { sumMoney } from '@leather.io/utils';
*/
import { sumMoney, truncateMiddle } from '@leather.io/utils';

import { isTxid } from '@shared/cat21/spent-outpoints';
import { RouteUrls } from '@shared/route-urls';

/* HACK -- Cat21: amounts are named with their value in dollars (`useAmountText`). Upstream:
import { formatCurrency } from '@app/common/currency-formatter';
*/
import { useLocationStateWithCache } from '@app/common/hooks/use-location-state';
// HACK -- Cat21: the notice while the coins the dialog reads are unread.
import { BtcBalanceNotKnown } from '@app/components/balance/btc-balance-not-known';
import {
  UncheckedCoinsLine,
  uncheckedAmountText,
} from '@app/components/balance/unchecked-coins-line';
// HACK -- Cat21: the person's setting to hide amounts.
import { PrivateText } from '@app/components/privacy/private-text';
// HACK -- Cat21: an amount in the unit of its size, with its value in dollars.
import { useAmountText } from '@app/features/psbt-signer/hooks/use-amount-text';
// HACK -- Cat21: whether the end of the list was in the window.
import { EndOfShown, scrollToSee } from '@app/features/shown-fee/end-of-shown';
import { useSeen } from '@app/features/shown-fee/use-seen';
/* HACK -- Cat21: the field shows the replacement's own fee (`ReplacementFeeInput`). Upstream:
import { BitcoinCustomFeeInput } from '@app/components/bitcoin-custom-fee/bitcoin-custom-fee-input';
*/
/* HACK -- Cat21: the recipients and amounts come from the bytes (`ReplacementOutputs`). Upstream:
import { BitcoinTransactionItem } from '@app/components/bitcoin-transaction-item/bitcoin-transaction-item';
*/
/* HACK -- Cat21: the three-state balance, shown as unknown when unread. Upstream:
import { useCurrentBtcBalanceWithFallback } from '@app/query/bitcoin/balance/btc-balance.hooks';
*/
import { useCurrentBtcBalance } from '@app/query/bitcoin/balance/btc-balance.hooks';
// HACK -- Cat21: the coins the dialog reads.
import {
  type CoinSetState,
  useCurrentNativeSegwitUtxos,
  useCurrentUtxos,
} from '@app/query/bitcoin/utxos/utxos.hooks';

// HACK -- Cat21: the fee-rate field over the fee the replacement pays.
import { ReplacementFeeInput, ReplacementFeeResult } from './components/replacement-fee-input';
// HACK -- Cat21: who gets what in the replacement.
import { ReplacementOutputs } from './components/replacement-outputs';
import { TransactionActions } from './components/transaction-actions';
// HACK -- Cat21: why no replacement is offered while descendants are unread.
import {
  droppedDescendantsMessage,
  replacementDescendantsMessage,
} from './hooks/cat21-rbf-descendants';
// HACK -- Cat21: what the dialog says while the inputs are checked.
import { checkingInputs } from './hooks/cat21-rbf-fee';
import { useBtcIncreaseFee } from './hooks/use-btc-increase-fee';

/* HACK -- Cat21: the data-testid prefix of the balance line's unchecked state. */
const increaseFeeBalanceUncheckedPrefix = 'increase-fee-balance-unchecked';

/* HACK -- Cat21: above the recipients for a transaction the wallet kept no copy of. */
const READ_FROM_SERVER =
  'This wallet has no copy of its own of this transaction, so it was read from the server. It was signed with your key, but it may be an old transaction that was never sent. Raise the fee only if you know these recipients and amounts.';

/* HACK -- Cat21: the first of two coin sets that is not known, or null once
   both are. */
function firstNotKnown(first: CoinSetState, second: CoinSetState) {
  if (first.state !== 'known') return first;
  if (second.state !== 'known') return second;
  return null;
}

/* HACK -- Cat21: the transactions the replacement drops, named before Submit. */
function DroppedDescendants({ message }: { message: string }) {
  return <Caption data-testid="increase-fee-descendants-dropped">{message}</Caption>;
}

/* HACK -- Cat21: the content scrolls, and `result` stands under it in a row of its own, so
   neither lies over the other. On a screen too low for the row and `contentMinHeight` the two
   scroll together. The footer is out of the flow of the sheet, which reserves its height only
   around content it wraps itself; its shadow stays under this part, so it veils nothing. */
const contentMinHeight = '160px';

interface FeeDialogBodyProps {
  result: ReactNode;
  /** The ref of the element around everything that scrolls. */
  setContent(element: HTMLElement | null): void;
  children: ReactNode;
}

function FeeDialogBody({ result, setContent, children }: FeeDialogBodyProps) {
  return (
    <Flex
      flexDirection="column"
      flex="1 1 auto"
      minHeight={0}
      overflowY="auto"
      bg="ink.background-primary"
      position="relative"
      zIndex={2}
      style={{ marginBottom: token('sizes.footerHeight') }}
    >
      <Box
        data-testid="increase-fee-content"
        flex="1 1 auto"
        isolation="isolate"
        overflowY="auto"
        style={{ minHeight: contentMinHeight }}
      >
        <Stack ref={setContent} gap="space.05" px="space.05" pb="space.05">
          {children}
        </Stack>
      </Box>
      {result && (
        <Box borderTop="default" flexShrink={0} px="space.05" pt="space.03">
          {result}
        </Box>
      )}
    </Flex>
  );
}

/* HACK -- Cat21: without the id of a transaction there is nothing to raise. Upstream:
export function IncreaseBtcFeeSheet() {
  const tx = useLocationStateWithCache('btcTx') as BitcoinTx;
*/
export function IncreaseBtcFeeSheet() {
  const txid = useLocationStateWithCache('txid');
  return isTxid(txid) ? <IncreaseFeeOf key={txid} txid={txid} /> : null;
}

function IncreaseFeeOf({ txid }: { txid: string }) {
  const navigate = useNavigate();
  const location = useLocation();

  /* HACK -- Cat21: Upstream:
  const btcTx = tx;
  */
  /* HACK -- Cat21: Upstream:
  const { btc: balance } = useCurrentBtcBalanceWithFallback();
  */
  const balance = useCurrentBtcBalance();
  const amountText = useAmountText();
  /* HACK -- Cat21: the replacement names each input's signing key from the
     native segwit coins; the taproot check before the broadcast reads the
     whole account's. With either unread it offers no
     replacement. */
  const { coinState: signingCoins } = useCurrentNativeSegwitUtxos();
  const { coinState: accountCoins } = useCurrentUtxos();
  const unknownCoins = firstNotKnown(signingCoins, accountCoins);
  /* HACK -- Cat21: `minimumFeeRate` is the form's start value (see below). Upstream:
  const { isBroadcasting, sizeInfo, onSubmit, validationSchema, recipients } =
    useBtcIncreaseFee(btcTx);
  */
  const {
    isBroadcasting,
    onSubmit,
    validationSchema,
    minimumFeeRate,
    original,
    originalFeeSats,
    isReadFromServer,
    descendants,
    bumpCheck,
    quoteFee,
    heldBack,
  } = useBtcIncreaseFee(txid);
  /* HACK -- Cat21: what the field holds once the check before signing is done. */
  const form = useRef<FormikProps<{ feeRate: string }>>(null);
  /* HACK -- Cat21: the fee input only once the coins are read, the inputs are
     proven clean and the descendants are known. */
  const offersBump =
    unknownCoins === null && bumpCheck.status === 'allowed' && descendants.status === 'known';
  /* HACK -- Cat21: one reason at a time. What spends the transaction comes
     first, but a failed read of it never hides why the check refuses. */
  const showsDescendants =
    bumpCheck.status === 'allowed' ||
    (descendants.status === 'blocked' &&
      !(
        descendants.reason === 'read-failed' &&
        bumpCheck.status === 'refused' &&
        bumpCheck.message !== replacementDescendantsMessage(descendants)
      ));

  /* HACK -- Cat21: Submit waits until the end of the list was in the window, as the list is
     now. The typed fee and "Back to you", which follows from it, are not part of it: the new
     fee stands in the row that is always in view. */
  const droppedMessage =
    descendants.status === 'known' ? droppedDescendantsMessage(descendants) : null;
  const list =
    offersBump && original !== null && originalFeeSats !== null
      ? JSON.stringify([
          txid,
          original.outputs.slice(0, -1),
          original.locktime,
          isReadFromServer,
          droppedMessage,
        ])
      : null;
  const { setEnd, setContent, isSeen, isToScroll } = useSeen(list);
  const waitId = useId();
  /* HACK -- Cat21: the end is that of the last line, without the room above the fee field. */
  const endOfList = <EndOfShown end={setEnd} data-testid="increase-fee-list-end" bottom={0} />;

  /* HACK -- Cat21: the balance line reads "Balance unknown" for an unread
     balance; the fee increase itself comes out of the transaction's own
     change. Upstream:
  const btcBalance = formatCurrency(sumMoney([balance.availableBalance, balance.outboundBalance]));
  */
  const balanceLine =
    balance.state === 'known' ? (
      <>
        Balance:{' '}
        <PrivateText>
          {amountText(
            BigInt(
              sumMoney([balance.btc.availableBalance, balance.btc.outboundBalance]).amount.toFixed(
                0
              )
            )
          )}
        </PrivateText>
      </>
    ) : (
      'Balance unknown'
    );

  function onClose() {
    void navigate(RouteUrls.Home);
  }

  /* HACK -- Cat21: Upstream:
  if (!tx) return null;
  */

  /* HACK -- Cat21: start at the lowest rate that replaces the transaction; the
     original's own rate (upstream, rounded to a whole number) never does. Upstream:
  const initialFeeRate = `${(tx.fee / sizeInfo.txVBytes).toFixed(0)}`;
  */
  const initialFeeRate = minimumFeeRate === null ? '' : `${minimumFeeRate}`;

  return (
    <>
      <Formik
        /* HACK -- Cat21: a fresh form once the descendants are read, so it
           starts at the minimum that includes their fees. */
        key={`${descendants.status}-${initialFeeRate}`}
        initialValues={{ feeRate: initialFeeRate }}
        /* HACK -- Cat21: Upstream:
        onSubmit={onSubmit}
        */
        innerRef={form}
        onSubmit={values => onSubmit(values, () => form.current?.values.feeRate)}
        validateOnChange={false}
        validateOnBlur={false}
        validateOnMount={false}
        validationSchema={validationSchema}
      >
        {/* HACK -- Cat21: `isSubmitting` covers the check before signing. Upstream:
        {({ submitForm }) => (
        */}
        {({ submitForm, isSubmitting }) => (
          <>
            <Sheet
              isShowing={location.pathname === RouteUrls.IncreaseBtcFee}
              onClose={onClose}
              header={<SheetHeader title="Increase fee" />}
              footer={
                <TransactionActions
                  /* HACK -- Cat21: Upstream:
                  isDisabled={isBroadcasting}
                  */
                  isDisabled={isBroadcasting || isSubmitting || !offersBump || !isSeen}
                  describedBy={isToScroll ? waitId : undefined}
                  /* HACK -- Cat21: busy during the check before signing too. Upstream:
                  isBroadcasting={isBroadcasting}
                  */
                  isBroadcasting={isBroadcasting || isSubmitting}
                  onSubmit={submitForm}
                  onCancel={() => navigate(RouteUrls.Home)}
                />
              }
              /* HACK -- Cat21: the dialog scrolls in a part of its own (`FeeDialogBody`). */
              wrapChildren={false}
            >
              {/* HACK -- Cat21: what Submit does stays in view between the part that scrolls
                  and the button. Upstream has the content alone:
              <Stack gap="space.05" px="space.05" pb="space.05">
              */}
              <FeeDialogBody
                setContent={setContent}
                result={
                  offersBump &&
                  originalFeeSats !== null && (
                    <Stack gap="space.02">
                      <ReplacementFeeResult
                        originalFeeSats={originalFeeSats}
                        quoteFee={quoteFee}
                        heldBack={heldBack}
                      />
                      {isToScroll && (
                        <Caption id={waitId} data-testid="increase-fee-to-read">
                          {scrollToSee.transaction}
                        </Caption>
                      )}
                    </Stack>
                  )
                }
              >
                <Suspense
                  fallback={
                    <Flex alignItems="center" justifyContent="center" p="space.06">
                      <Spinner />
                    </Flex>
                  }
                >
                  <Caption>
                    If your transaction is pending for a long time, its fee might not be high enough
                    to be included in a block. Update the fee for a higher value and try again.
                  </Caption>
                  {/* HACK -- Cat21: before the recipients and amounts it speaks of. */}
                  {offersBump && isReadFromServer && (
                    <Caption data-testid="increase-fee-read-from-server" color="ink.text-primary">
                      {READ_FROM_SERVER}
                    </Caption>
                  )}
                  <Stack gap="space.06">
                    {/* HACK -- Cat21: every recipient and amount of the transaction itself. Upstream:
                    {btcTx && <BitcoinTransactionItem transaction={btcTx} />}
                    */}
                    <Caption>Transaction {truncateMiddle(txid, 8)}</Caption>
                    {offersBump && original !== null && originalFeeSats !== null && (
                      <Box position="relative">
                        <ReplacementOutputs
                          outputs={original.outputs}
                          isMint={original.locktime === 21}
                          originalFeeSats={originalFeeSats}
                          quoteFee={quoteFee}
                        />
                        {droppedMessage === null && endOfList}
                      </Box>
                    )}
                    <Stack gap="space.04">
                      {/* HACK -- Cat21: the fee input only on known coins. */}
                      {unknownCoins && (
                        <BtcBalanceNotKnown balance={unknownCoins} subject="coins" />
                      )}
                      {/* HACK -- Cat21: the inputs are being checked, or why the fee stays as it is. */}
                      {!unknownCoins && bumpCheck.status !== 'allowed' && !showsDescendants && (
                        <Caption
                          data-testid="increase-fee-inputs-blocked"
                          data-reason={
                            bumpCheck.status === 'refused' ? bumpCheck.reason : undefined
                          }
                        >
                          {bumpCheck.status === 'checking' ? checkingInputs : bumpCheck.message}
                        </Caption>
                      )}
                      {/* HACK -- Cat21: the descendants the replacement must pay for are unread or unreadable. */}
                      {!unknownCoins && showsDescendants && descendants.status !== 'known' && (
                        <Caption data-testid="increase-fee-descendants-blocked">
                          {replacementDescendantsMessage(descendants)}
                        </Caption>
                      )}
                      {/* HACK -- Cat21: what the replacement drops along with the original. */}
                      {offersBump && droppedMessage !== null && (
                        <Flex position="relative" flexDirection="column">
                          <DroppedDescendants message={droppedMessage} />
                          {endOfList}
                        </Flex>
                      )}
                      {offersBump && originalFeeSats !== null && (
                        <Stack gap="space.01">
                          {/* HACK -- Cat21: Upstream:
                          <BitcoinCustomFeeInput
                            isSendingMax={false}
                            recipients={recipients}
                            hasInsufficientBalanceError={false}
                            customFeeInitialValue={initialFeeRate}
                          />
                          */}
                          <ReplacementFeeInput
                            quoteFee={quoteFee}
                            isDisabled={isBroadcasting || isSubmitting}
                          />
                        </Stack>
                      )}

                      {/* HACK -- Cat21: no line while the balance loads. Upstream:
                      {balance && <Caption>Balance: {btcBalance}</Caption>}
                      */}
                      {/* HACK -- Cat21: while a coin is unchecked the balance is not
                          known: "Unknown", why, and "Try again". */}
                      {balance.state === 'known' && balance.unchecked.length > 0 ? (
                        <Stack gap="space.01">
                          <Caption data-testid={`${increaseFeeBalanceUncheckedPrefix}-unknown`}>
                            Balance: {uncheckedAmountText}
                          </Caption>
                          <UncheckedCoinsLine
                            unchecked={balance.unchecked}
                            testIdPrefix={increaseFeeBalanceUncheckedPrefix}
                          />
                        </Stack>
                      ) : (
                        balance.state !== 'loading' && <Caption>{balanceLine}</Caption>
                      )}
                    </Stack>
                  </Stack>
                </Suspense>
              </FeeDialogBody>
            </Sheet>
            <Outlet />
          </>
        )}
      </Formik>
    </>
  );
}
