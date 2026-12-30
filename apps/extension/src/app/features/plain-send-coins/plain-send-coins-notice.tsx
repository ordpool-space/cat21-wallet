import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Flex, HStack, Stack, styled } from 'leather-styles/jsx';
import type { CoinLinkFor, UtxoAssetDetail } from 'ordpool-sdk/core';

import { getBitcoinExplorerLink } from '@leather.io/features';
import { serverFor } from '@leather.io/models';
import { Button } from '@leather.io/ui';

import type { HeldAs } from '@shared/cat21/spent-outpoints';

import { useReadAgainWhileHeld } from '@app/common/hooks/use-read-again-while-held';
import { readFailureReason } from '@app/common/read-failure-reason';
import {
  UncheckedCoinsLine,
  uncheckedAmountText,
  uncheckedCoinsReasonOf,
} from '@app/components/balance/unchecked-coins-line';
import { FormError } from '@app/components/form-error';
import { AvailableBalance } from '@app/components/layout/card/components/available-balance';
import { TransactionError } from '@app/components/rpc-transaction-request/transaction-error';
import { Cat21CoinContentLine } from '@app/features/cat21-confirmation/cat21-coin-content-line';
import { useRuneEtchingTxids } from '@app/features/cat21-confirmation/cat21-funding-notice';
import { walletCoinLink } from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { runeNamesShown } from '@app/features/cat21-confirmation/counted-assets';
import { useAmountText } from '@app/features/psbt-signer/hooks/use-amount-text';
import { readFailedBtcReads } from '@app/query/common/account-balance/retry-failed-btc-reads';
import { useCurrentNetworkState } from '@app/store/networks/networks.hooks';

import { notEnoughText } from './not-enough-text';
import {
  heldCoinsLine,
  isCoinsNoticeShown,
  keptOutView,
  plainSendAvailableSats,
  plainSendCta,
} from './plain-send-coins.model';
import type { PlainSendCoinsView } from './use-plain-send-coins';

/** The words of the line, kept here so the screens and the specs read one copy. */
export const plainSendCopy = {
  notCheckable:
    'These coins can’t be checked for inscriptions, cats, runes and rare sats on this network.',
  signedInputs: 'What your coins in this request carry',
  plain: 'Plain bitcoin',
  checking: 'Checking…',
  contentUnknown: 'Content unknown',
  inputNotCheckable: 'Can’t be checked on this network',
  availableChecking: 'Checking…',
  availableUnknown: 'Unknown',
  coinsUnknown: 'The wallet could not read this account’s coins, so sending waits until they load.',
};

/**
 * The "Available balance" of a plain send: the spendable coins' total, or a
 * word while that total is not known, never the account balance, which counts
 * the coins the send keeps out.
 */
function plainSendAvailableText(
  coins: PlainSendCoinsView,
  amountText: (sats: bigint) => string
): string {
  const sats = plainSendAvailableSats(coins);
  if (sats != null) return amountText(BigInt(sats));
  return coins.status === 'checking'
    ? plainSendCopy.availableChecking
    : plainSendCopy.availableUnknown;
}

/** The data-testid prefix of the available line's unchecked state. */
const plainSendAvailableUncheckedPrefix = 'plain-send-available-unchecked';

interface PlainSendAvailableBalanceProps {
  coins: PlainSendCoinsView;
  isPrivate: boolean;
}

/**
 * The "Available balance" line of a plain send: the spendable coins' total,
 * or "Unknown" with how many coins could not be checked and why, and "Try
 * again", while the cat probe could not check a payment coin.
 */
export function PlainSendAvailableBalance({ coins, isPrivate }: PlainSendAvailableBalanceProps) {
  const amountText = useAmountText();
  if (coins.unchecked.length === 0) {
    return (
      <AvailableBalance balance={plainSendAvailableText(coins, amountText)} isPrivate={isPrivate} />
    );
  }
  return (
    <Stack gap="space.01" width="100%">
      <AvailableBalance balance={uncheckedAmountText} isPrivate={false} />
      <UncheckedCoinsLine
        unchecked={coins.unchecked}
        testIdPrefix={plainSendAvailableUncheckedPrefix}
      />
    </Stack>
  );
}

/**
 * Where an asset line links, for the current network, with rune etchings
 * resolved for the runes the given coins carry (the cat21 dialog's links).
 */
export function useCoinLinkFor(assets: readonly UtxoAssetDetail[]): CoinLinkFor {
  const { chain } = useCurrentNetworkState();
  const runeTxids = useRuneEtchingTxids(
    assets.flatMap(runeNamesShown),
    serverFor('ord', chain.bitcoin.bitcoinNetwork)
  );
  return walletCoinLink({
    mainnet: chain.bitcoin.bitcoinNetwork === 'mainnet',
    runeEtchingTxid: name => runeTxids[name] ?? null,
    txLink: txid =>
      getBitcoinExplorerLink({
        id: txid,
        type: 'tx',
        networkPreference: chain.bitcoin.bitcoinNetwork,
      }),
  });
}

interface PlainSendCoinsNoticeProps {
  coins: PlainSendCoinsView;
  /** Whether the screen says already, as a reason of its own, that coins are in use. */
  isUseSaid: boolean;
}

/**
 * The line before a plain send's CTA: each coin the send keeps out in the
 * SDK's words (`keptOutCoinView`: why it is kept out, then what it carries),
 * Retry when a coin's scan failed or named nothing, and on a network without
 * content indexes that the coins are spent unchecked. Coins that a transaction of
 * this wallet holds are left out too, and it says so.
 */
export function PlainSendCoinsNotice({ coins, isUseSaid }: PlainSendCoinsNoticeProps) {
  const linkFor = useCoinLinkFor(coins.keptOut.assets.map(coin => coin.assets));
  const heldLine = isUseSaid ? null : heldCoinsLine(coins);
  const view = keptOutView(coins, linkFor);
  if (!isCoinsNoticeShown(coins, isUseSaid)) return null;
  return (
    <Flex
      direction="column"
      gap="space.02"
      p="space.03"
      borderRadius="sm"
      backgroundColor="ink.background-secondary"
      width="100%"
      data-testid={SendCryptoAssetSelectors.PlainSendKeptOut}
    >
      {heldLine ? (
        <styled.p textStyle="body.02" data-testid={SendCryptoAssetSelectors.PlainSendHeldCoins}>
          {heldLine}
        </styled.p>
      ) : null}
      {view?.notCheckable ? (
        <styled.p textStyle="body.02" data-testid={SendCryptoAssetSelectors.PlainSendNotCheckable}>
          {plainSendCopy.notCheckable}
        </styled.p>
      ) : null}
      {view?.coins.map((coin, coinIndex) => (
        <Flex key={coinIndex} direction="column" gap="space.02">
          <styled.span
            textStyle="label.02"
            data-testid={SendCryptoAssetSelectors.PlainSendKeptOutHeading}
          >
            {coin.heading}
          </styled.span>
          {coin.assetLines.map((line, index) => (
            <Cat21CoinContentLine
              key={`${index}-${line.text}`}
              line={line}
              asset
              testId={SendCryptoAssetSelectors.PlainSendKeptOutAsset}
            />
          ))}
        </Flex>
      ))}
      {coins.unchecked.length > 0 ? (
        <styled.span
          textStyle="caption.02"
          color="ink.text-subdued"
          overflowWrap="anywhere"
          data-testid={SendCryptoAssetSelectors.PlainSendKeptOutCause}
        >
          {uncheckedCoinsReasonOf(coins.unchecked)}
        </styled.span>
      ) : null}
      {view && view.unknownCount > 0 ? (
        <Flex gap="space.03" alignItems="center" flexWrap="wrap">
          <styled.button
            type="button"
            onClick={() => coins.retryScans()}
            aria-busy={coins.isReadAgain}
            textStyle="label.02"
            textDecoration="underline"
            cursor="pointer"
            data-testid={SendCryptoAssetSelectors.PlainSendKeptOutRetry}
          >
            Retry
          </styled.button>
        </Flex>
      ) : null}
    </Flex>
  );
}

/**
 * Why a plain send is held: its coins are not settled, the spendable coins
 * fall short (`held`: how the coins are held that would do), or the send cannot
 * be priced at all (`reason` says why).
 */
type PlainSendHold =
  | { kind: 'coins' }
  | { kind: 'shortfall'; held: HeldAs | null }
  | { kind: 'invalid'; reason: string };

interface PlainSendHeldProps {
  coins: PlainSendCoinsView;
  hold: PlainSendHold;
  /** A site's request is answered with a rejection; a wallet screen has none (`null`). */
  onReject: (() => void) | null;
}

/**
 * A plain send while it cannot go on: the coins are still checked or could
 * not be read, or the coins the send may spend fall short (the existing
 * "Available balance insufficient"). It says why, and the kept-out line says
 * which coins do not count. A site's request can be rejected here. Coins that
 * could not be read are read again while it is shown (`useReadAgainWhileHeld`).
 */
export function PlainSendHeld({ coins, hold, onReject }: PlainSendHeldProps) {
  const cta = plainSendCta(coins);
  const { coinsUnknown } = coins;
  useReadAgainWhileHeld(coins.status === 'coins-unknown', readFailedBtcReads);
  return (
    <Stack gap="space.04" p="space.05" width="100%">
      {hold.kind === 'shortfall' ? (
        <TransactionError
          isInsufficientBalance
          isLoading={false}
          text={notEnoughText(hold.held, 'Available balance insufficient')}
        />
      ) : null}
      {hold.kind === 'invalid' ? <FormError text={hold.reason} /> : null}
      {hold.kind === 'coins' ? (
        <styled.p textStyle="body.02" data-testid={SendCryptoAssetSelectors.PlainSendChecking}>
          {cta.label ?? plainSendCopy.coinsUnknown}
        </styled.p>
      ) : null}
      {coinsUnknown?.errorMessage ? (
        <styled.span
          textStyle="caption.02"
          color="ink.text-subdued"
          overflowWrap="anywhere"
          data-testid={SendCryptoAssetSelectors.BtcBalanceUnknownReason}
        >
          Reason: {readFailureReason(coinsUnknown.errorMessage)}
        </styled.span>
      ) : null}
      <PlainSendCoinsNotice
        coins={coins}
        isUseSaid={hold.kind === 'shortfall' && hold.held !== null}
      />
      <HStack gap="space.03">
        {onReject ? (
          <Button
            size="sm"
            variant="outline"
            data-testid={SendCryptoAssetSelectors.BtcBalanceReject}
            onClick={() => onReject()}
          >
            Reject
          </Button>
        ) : null}
        {coinsUnknown ? (
          <Button
            size="sm"
            variant="outline"
            aria-busy={coinsUnknown.isRetrying}
            onClick={() => coinsUnknown.retry()}
          >
            Try again
          </Button>
        ) : null}
      </HStack>
    </Stack>
  );
}
