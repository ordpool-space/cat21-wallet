import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Flex, styled } from 'leather-styles/jsx';
import { coinAssetLines } from 'ordpool-sdk/core';

import { truncateMiddle } from '@leather.io/utils';

import { Cat21CoinContentLine } from '@app/features/cat21-confirmation/cat21-coin-content-line';

import { plainSendCopy, useCoinLinkFor } from './plain-send-coins-notice';
import { coinOutpoint } from './plain-send-coins.model';
import type { SignedInputContent } from './plain-send-coins.types';
import { useSignedInputContents } from './use-plain-send-coins';

/** An input the request has the wallet sign, as the signer parses it. */
interface SignedInput {
  txid: string;
  index?: number;
  toSign: boolean;
}

interface PsbtSignedInputsContentProps {
  inputs: SignedInput[];
}

/** The outpoints of the inputs the wallet signs. */
function signedOutpoints(inputs: SignedInput[]): string[] {
  return inputs.flatMap(input =>
    input.toSign && input.index != null && input.txid !== ''
      ? [coinOutpoint({ txid: input.txid, vout: input.index })]
      : []
  );
}

/**
 * What each input a signPsbt request has the wallet sign carries, always
 * visible above the collapsed inputs and outputs: the SDK's asset lines,
 * "Plain bitcoin", "Content unknown" for a failed or unindexed scan (with
 * Retry), or that the coin cannot be checked on this network. It names and
 * never blocks: the request is the site's, and the person decides.
 */
export function PsbtSignedInputsContent({ inputs }: PsbtSignedInputsContentProps) {
  const outpoints = signedOutpoints(inputs);
  const contents = useSignedInputContents(outpoints);
  const named = outpoints.map(outpoint => ({ outpoint, content: contents.contentOf(outpoint) }));
  const linkFor = useCoinLinkFor(
    named.flatMap(({ content }) => (content.state === 'assets' ? [content.assets] : []))
  );
  if (outpoints.length === 0) return null;
  return (
    <Flex
      direction="column"
      gap="space.02"
      px="space.05"
      py="space.03"
      data-testid={SendCryptoAssetSelectors.PsbtSignedInputContent}
    >
      <styled.span textStyle="label.02">{plainSendCopy.signedInputs}</styled.span>
      {named.map(({ outpoint, content }) => (
        <Flex key={outpoint} direction="column" gap="space.01">
          <styled.span textStyle="caption.02" color="ink.text-subdued" title={outpoint}>
            {truncateMiddle(outpoint)}
          </styled.span>
          <SignedInputLine
            content={content}
            linkFor={linkFor}
            onRetry={contents.retryScans}
            isRetrying={contents.isRetrying}
          />
        </Flex>
      ))}
    </Flex>
  );
}

interface SignedInputLineProps {
  content: SignedInputContent;
  linkFor: ReturnType<typeof useCoinLinkFor>;
  onRetry(): void;
  isRetrying: boolean;
}

function SignedInputLine({ content, linkFor, onRetry, isRetrying }: SignedInputLineProps) {
  if (content.state === 'assets') {
    return (
      <>
        {coinAssetLines(content.assets, { linkFor }).map((line, index) => (
          <Cat21CoinContentLine
            key={`${index}-${line.text}`}
            line={line}
            asset
            testId={SendCryptoAssetSelectors.PsbtSignedInputAsset}
          />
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
        <styled.button
          type="button"
          onClick={onRetry}
          aria-busy={isRetrying}
          textStyle="label.02"
          textDecoration="underline"
          cursor="pointer"
        >
          Retry
        </styled.button>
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
