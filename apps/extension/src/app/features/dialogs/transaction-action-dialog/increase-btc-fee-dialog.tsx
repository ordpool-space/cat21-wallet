import { Suspense, useRef } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';

import { Formik, type FormikProps } from 'formik';
import { Flex, Stack } from 'leather-styles/jsx';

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

import { formatCurrency } from '@app/common/currency-formatter';
import { useLocationStateWithCache } from '@app/common/hooks/use-location-state';
// HACK -- Cat21: the notice while the coins the dialog reads are unread.
import { BtcBalanceNotKnown } from '@app/components/balance/btc-balance-not-known';
import {
  UncheckedCoinsLine,
  uncheckedAmountText,
} from '@app/components/balance/unchecked-coins-line';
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
import { ReplacementFeeInput } from './components/replacement-fee-input';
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

/* HACK -- Cat21: above the button for a transaction the wallet kept no copy of. */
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
function DroppedDescendants({ message }: { message: string | null }) {
  if (message == null) return null;
  return <Caption data-testid="increase-fee-descendants-dropped">{message}</Caption>;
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
    hasFeeChanged,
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

  /* HACK -- Cat21: the balance line reads "Balance unknown" for an unread
     balance; the fee increase itself comes out of the transaction's own
     change. Upstream:
  const btcBalance = formatCurrency(sumMoney([balance.availableBalance, balance.outboundBalance]));
  */
  const balanceLine =
    balance.state === 'known'
      ? `Balance: ${formatCurrency(sumMoney([balance.btc.availableBalance, balance.btc.outboundBalance]))}`
      : 'Balance unknown';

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
                  isDisabled={isBroadcasting || isSubmitting || !offersBump}
                  /* HACK -- Cat21: busy during the check before signing too. Upstream:
                  isBroadcasting={isBroadcasting}
                  */
                  isBroadcasting={isBroadcasting || isSubmitting}
                  onSubmit={submitForm}
                  onCancel={() => navigate(RouteUrls.Home)}
                />
              }
            >
              <Stack gap="space.05" px="space.05" pb="space.05">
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
                  <Stack gap="space.06">
                    {/* HACK -- Cat21: every recipient and amount of the transaction itself. Upstream:
                    {btcTx && <BitcoinTransactionItem transaction={btcTx} />}
                    */}
                    <Caption>Transaction {truncateMiddle(txid, 8)}</Caption>
                    {offersBump && original !== null && originalFeeSats !== null && (
                      <ReplacementOutputs
                        outputs={original.outputs}
                        isMint={original.locktime === 21}
                        originalFeeSats={originalFeeSats}
                        quoteFee={quoteFee}
                      />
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
                      {offersBump && descendants.status === 'known' && (
                        <DroppedDescendants message={droppedDescendantsMessage(descendants)} />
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
                            originalFeeSats={originalFeeSats}
                            quoteFee={quoteFee}
                            hasFeeChanged={hasFeeChanged}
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
                  {/* HACK -- Cat21: it stays in view above the button, however long the list is. */}
                  {offersBump && isReadFromServer && (
                    <Caption
                      data-testid="increase-fee-read-from-server"
                      position="sticky"
                      bottom={0}
                      py="space.03"
                      bg="ink.background-primary"
                      color="ink.text-primary"
                    >
                      {READ_FROM_SERVER}
                    </Caption>
                  )}
                </Suspense>
              </Stack>
            </Sheet>
            <Outlet />
          </>
        )}
      </Formik>
    </>
  );
}
