import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Flex, styled } from 'leather-styles/jsx';
import { coinAssetLines, fundingNoticeView } from 'ordpool-sdk/core';

import { truncateMiddle } from '@leather.io/utils';

import { Cat21CoinContentLine } from '@app/features/cat21-confirmation/cat21-coin-content-line';
import { coinOnNetworkCopy } from '@app/features/psbt-signer/coin-on-network';
import { ShortenedText } from '@app/features/psbt-signer/components/shortened-text';
import type { CoinsOnNetwork } from '@app/features/psbt-signer/hooks/use-coins-on-network';
import type { ShownContent } from '@app/features/psbt-signer/psbt-signing.types';
import { assetsCarried, unnumberedCatIds } from '@app/features/psbt-signer/what-can-change';

import { plainSendCopy, useCoinLinkFor } from './plain-send-coins-notice';
import { coinOutpoint } from './plain-send-coins.model';
import type { SignedInputContent } from './plain-send-coins.types';
import { type SignedInputContents, useSignedInputContents } from './use-plain-send-coins';

/**
 * An input of the request, as the signer parses it (`PsbtInput`): `index` is
 * absent and `txid` empty when the PSBT does not name the outpoint it spends.
 */
interface RequestInput {
  address: string | null;
  txid: string;
  index?: number;
  toSign: boolean;
}

/** An input the dialog names: one the wallet signs, or one on the wallet's own addresses. */
interface SignedInput {
  txid: string;
  index?: number;
  named: boolean;
}

/**
 * Which inputs the dialog names: every input the wallet signs, whether the
 * signer marks it (`toSign`, the index-zero addresses) or the descriptor signs
 * it (`signedInputIndexes`, a wsh policy), every input whose scripts contain
 * one of the wallet's keys (`ownInputs`), and every input on the wallet's own
 * addresses it does not sign.
 */
export function inputsTheWalletNames(
  inputs: RequestInput[],
  wallet: {
    signedInputIndexes: readonly number[];
    ownAddresses: readonly string[];
    ownInputs: readonly number[];
  }
): SignedInput[] {
  return inputs.map((input, position) => ({
    txid: input.txid,
    index: input.index,
    named:
      input.toSign ||
      wallet.signedInputIndexes.includes(position) ||
      wallet.ownInputs.includes(position) ||
      (input.address != null && wallet.ownAddresses.includes(input.address)),
  }));
}

/** An input the dialog names: its outpoint, or `null` when the PSBT names none. */
interface SignedOutpoint {
  key: string;
  position: number;
  outpoint: string | null;
}

/** Why a named input without an outpoint in the PSBT has unknown content. */
const noOutpoint = 'The request does not name the coin this input spends.';
const notOnNetwork = 'The network did not find this coin.';

interface PsbtSignedInputsContentProps {
  inputs: SignedInput[];
  /** What the network says about the coins of the request. */
  coins: CoinsOnNetwork;
  /** Runs the scan a press on Retry asks for: the dialog's ticks end with it. */
  onRetry(scanAgain: () => void): void;
}

/** Every input the dialog names, each with its outpoint when the PSBT names one. */
function signedOutpoints(inputs: SignedInput[]): SignedOutpoint[] {
  return inputs.flatMap((input, position): SignedOutpoint[] => {
    if (!input.named) return [];
    const key = `input-${position}`;
    if (input.index == null || input.txid === '') return [{ key, position, outpoint: null }];
    return [{ key, position, outpoint: coinOutpoint({ txid: input.txid, vout: input.index }) }];
  });
}

/** The coins to scan, each once: a request can name a coin at two inputs. */
function outpointsToScan(signed: SignedOutpoint[]): string[] {
  return [...new Set(signed.flatMap(({ outpoint }) => outpoint ?? []))];
}

/**
 * What each coin carries that the network has. The transaction a coin comes
 * from says who owns it and how much it is, not what it carries, so the content
 * of one the network did not find or answer for is unknown and not looked up.
 */
export function useContentsOfCoins(
  outpoints: string[],
  coins: CoinsOnNetwork
): SignedInputContents {
  const found = outpoints.filter(outpoint => coins.coinOf(outpoint)?.state === 'found');
  const contents = useSignedInputContents(found);
  return {
    ...contents,
    contentOf(outpoint) {
      if (found.includes(outpoint)) return contents.contentOf(outpoint);
      if (coins.isReading) return { state: 'checking' };
      const isAnswered = coins.coinOf(outpoint)?.state !== 'read-failed';
      return unknownContent(isAnswered ? notOnNetwork : coinOnNetworkCopy.notChecked);
    },
  };
}

interface NamedContents {
  /**
   * Whether the content scan of a named input still runs. A finished scan counts
   * as checked whatever it answers, "Content unknown" included.
   */
  isChecking: boolean;
  /** What the dialog says each named coin carries, at its input. */
  contents: ShownContent[];
  /** Whether the content of a coin, or the coin itself, had no answer, so that another read may give it. */
  isUnread(outpoint: string): boolean;
  readUnreadAgain(): void;
}

export function useNamedContents(inputs: SignedInput[], coins: CoinsOnNetwork): NamedContents {
  const signed = signedOutpoints(inputs);
  const outpoints = outpointsToScan(signed);
  const { contentOf, retryScans } = useContentsOfCoins(outpoints, coins);
  return {
    isUnread(outpoint) {
      const coin = coins.coinOf(outpoint)?.state;
      if (coin !== 'found') return coin === 'read-failed';
      const content = contentOf(outpoint);
      return (
        content.state === 'unknown' || (content.state === 'assets' && content.assets.incomplete)
      );
    },
    readUnreadAgain() {
      retryScans();
      if (outpoints.some(outpoint => coins.coinOf(outpoint)?.state === 'read-failed')) {
        coins.readAgain();
      }
    },
    isChecking: outpoints.some(outpoint => contentOf(outpoint).state === 'checking'),
    contents: signed.flatMap(({ position, outpoint }) =>
      outpoint === null ? [] : [{ position, outpoint, carries: assetsCarried(contentOf(outpoint)) }]
    ),
  };
}

/**
 * What each of the wallet's inputs in a signPsbt request carries (every input
 * it signs, and every input on its own addresses it does not sign), always
 * visible above the collapsed inputs and outputs: the SDK's asset lines,
 * "Plain bitcoin", "Content unknown" for a failed or unindexed scan (with
 * Retry), or that the coin cannot be checked on this network. Under a coin the
 * network does not have it says so. The content of a coin refuses no request:
 * Confirm waits until it was looked up, and then the person decides.
 */
export function PsbtSignedInputsContent({ inputs, coins, onRetry }: PsbtSignedInputsContentProps) {
  const signed = signedOutpoints(inputs);
  const contents = useContentsOfCoins(outpointsToScan(signed), coins);
  const named = signed.map(({ key, outpoint }) => ({
    key,
    label: outpoint ?? '',
    content: outpoint == null ? unknownContent(noOutpoint) : contents.contentOf(outpoint),
  }));
  const linkFor = useCoinLinkFor(
    named.flatMap(({ content }) => (content.state === 'assets' ? [content.assets] : []))
  );
  if (signed.length === 0) return null;
  return (
    <Flex
      direction="column"
      gap="space.02"
      px="space.05"
      py="space.03"
      data-testid={SendCryptoAssetSelectors.PsbtSignedInputContent}
    >
      <styled.span textStyle="label.02">{plainSendCopy.signedInputs}</styled.span>
      {named.map(({ key, label, content }) => (
        <Flex key={key} direction="column" gap="space.01">
          <styled.span textStyle="caption.02" color="ink.text-subdued" title={label}>
            {truncateMiddle(label)}
          </styled.span>
          <SignedInputLine
            content={content}
            linkFor={linkFor}
            // Nothing is looked up for a coin the network does not have.
            onRetry={
              coins.coinOf(label)?.state === 'found' ? () => onRetry(contents.retryScans) : null
            }
          />
          {label ? <CoinOnNetworkLine outpoint={label} coins={coins} /> : null}
        </Flex>
      ))}
    </Flex>
  );
}

interface CoinOnNetworkLineProps {
  outpoint: string;
  coins: CoinsOnNetwork;
}

function CoinOnNetworkLine({ outpoint, coins }: CoinOnNetworkLineProps) {
  if (coins.isReadingCoin(outpoint)) {
    return (
      <styled.span
        textStyle="body.02"
        color="ink.text-subdued"
        data-testid={SendCryptoAssetSelectors.PsbtCoinReading}
      >
        {coinOnNetworkCopy.reading}
      </styled.span>
    );
  }
  const coin = coins.coinOf(outpoint);
  if (coin?.state === 'not-found') {
    return (
      <styled.span textStyle="body.02" data-testid={SendCryptoAssetSelectors.PsbtCoinNotFound}>
        {coinOnNetworkCopy.notFound}
      </styled.span>
    );
  }
  return null;
}

interface RetryButtonProps {
  onRetry(): void;
}

function RetryButton({ onRetry }: RetryButtonProps) {
  return (
    <styled.button
      type="button"
      onClick={onRetry}
      textStyle="label.02"
      textDecoration="underline"
      cursor="pointer"
    >
      Retry
    </styled.button>
  );
}

function unknownContent(reason: string): SignedInputContent {
  return { state: 'unknown', reason };
}

interface SignedInputLineProps {
  content: SignedInputContent;
  linkFor: ReturnType<typeof useCoinLinkFor>;
  onRetry: (() => void) | null;
}

function SignedInputLine({ content, linkFor, onRetry }: SignedInputLineProps) {
  if (content.state === 'assets') {
    // A partial scan: the SDK's box words for a coin whose contents could not
    // be checked, its heading over what it did find (`fundingNoticeView`).
    const partial = content.assets.incomplete
      ? fundingNoticeView(
          { bucket: 'assets', assets: content.assets },
          { status: 'asset-notice', linkFor }
        )
      : null;
    const lines = partial ? partial.assetLines : coinAssetLines(content.assets, { linkFor });
    return (
      <>
        {partial ? (
          <styled.span
            textStyle="label.02"
            data-testid={SendCryptoAssetSelectors.PsbtSignedInputHeading}
          >
            {partial.heading}
          </styled.span>
        ) : null}
        {lines.map((line, index) => (
          <Cat21CoinContentLine
            key={`${index}-${line.text}`}
            line={line}
            asset
            testId={SendCryptoAssetSelectors.PsbtSignedInputAsset}
          />
        ))}
        {/* Their line has no number to know a cat by, so each stands here with its id. */}
        {unnumberedCatIds(content.assets).map(catId => (
          <styled.span
            key={catId}
            textStyle="body.02"
            overflowWrap="anywhere"
            data-testid={SendCryptoAssetSelectors.PsbtSignedInputCatId}
          >
            Cat id <ShortenedText text={catId} />
          </styled.span>
        ))}
      </>
    );
  }
  if (content.state === 'unknown') {
    return (
      <Flex gap="space.03" alignItems="center" flexWrap="wrap">
        <styled.span
          textStyle="body.02"
          title={content.reason}
          data-testid={SendCryptoAssetSelectors.PsbtSignedInputUnknown}
        >
          {plainSendCopy.contentUnknown}
        </styled.span>
        {onRetry ? <RetryButton onRetry={onRetry} /> : null}
      </Flex>
    );
  }
  if (content.state === 'not-checkable') {
    return (
      <styled.span
        textStyle="body.02"
        data-testid={SendCryptoAssetSelectors.PsbtSignedInputNotCheckable}
      >
        {plainSendCopy.inputNotCheckable}
      </styled.span>
    );
  }
  return (
    <styled.span textStyle="body.02" color="ink.text-subdued">
      {content.state === 'plain' ? plainSendCopy.plain : plainSendCopy.checking}
    </styled.span>
  );
}
