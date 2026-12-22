import { Flex, styled } from 'leather-styles/jsx';
import { NBSP } from 'ordpool-sdk/core';

import { Button } from '@leather.io/ui';

import {
  ASK_MAYBE_POSTED,
  ASK_NOT_POSTED,
  Cat21OrderbookError,
  Cat21OrderbookPublishState,
} from '@app/common/cat21-orderbook/cat21-orderbook.types';
import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';

interface Cat21OrderbookPublishStatusProps {
  state: Exclude<Cat21OrderbookPublishState, { step: 'idle' }>;
  /** Dismiss the popup (both success and error offer this). */
  onClose(): void;
}

const PROGRESS_COPY: Record<'resolving' | 'signing-session' | 'posting', string> = {
  resolving: 'Reading your cat from the chain…',
  'signing-session': 'Approve the signature to prove you own this cat.',
  posting: 'Listing on the orderbook…',
};

/** Human-readable line per Orderbook error code, never the raw code. */
function errorCopy(error: Cat21OrderbookError): string {
  switch (error.code) {
    case 'session-rejected':
      return 'The orderbook could not verify your signature. Please try again.';
    case 'not-current-owner':
      return 'This cat is no longer at your address, so it cannot be listed.';
    case 'cats-bundle-drift':
      return 'The cats on this UTXO changed since you opened this screen. Reopen and try again.';
    case 'outpoint-mismatch':
      return 'This cat has moved. Reopen the cat and list it again.';
    case 'cat-not-found':
      return 'The orderbook could not find this cat. It may not be indexed yet.';
    case 'network-mismatch':
      return 'Network mismatch between the wallet and the orderbook.';
    case 'rate-limited':
      return 'Too many asks in a short time. Wait a minute and try again.';
    case 'coin-already-spent':
    case 'coin-maybe-spent':
    case 'spent-coins-unreadable':
      return ASK_NOT_POSTED[error.code];
    case 'maybe-posted':
      return ASK_MAYBE_POSTED;
    case 'network-error':
      return 'Could not reach the orderbook. Check your connection and try again.';
    case 'rejected':
    default:
      return 'The orderbook rejected this ask.';
  }
}

/**
 * Renders the in-wallet orderbook publish flow after the createAsk
 * gate has succeeded: a progress line while resolving / signing /
 * posting, then a terminal success or error card. Presentational:
 * the container (`Cat21ConfirmRoute`) owns the state machine and the
 * close navigation.
 */
export function Cat21OrderbookPublishStatus({ state, onClose }: Cat21OrderbookPublishStatusProps) {
  if (state.step === 'success') {
    return (
      <Content>
        <Flex flexDirection="column" gap="space.04" p="space.05">
          <styled.h1 textStyle="heading.03">Listed on the orderbook</styled.h1>
          <styled.p textStyle="body.02" color="ink.text-subdued">
            Cat{NBSP}#{state.catNumber} is now for sale. Anyone can find it on the orderbook and buy
            it at your asking price.
          </styled.p>
          <Button fullWidth onClick={onClose} data-testid="orderbook-publish-done">
            Done
          </Button>
        </Flex>
      </Content>
    );
  }

  if (state.step === 'error') {
    return (
      <Content>
        <Flex flexDirection="column" gap="space.04" p="space.05">
          <styled.h1 textStyle="heading.03">Couldn't list this cat</styled.h1>
          <ErrorLabel>{errorCopy(state.error)}</ErrorLabel>
          <Button fullWidth onClick={onClose} data-testid="orderbook-publish-error-close">
            Close
          </Button>
        </Flex>
      </Content>
    );
  }

  return (
    <Content>
      <Flex
        flexDirection="column"
        gap="space.04"
        p="space.05"
        data-testid="orderbook-publish-progress"
      >
        <styled.h1 textStyle="heading.03">Listing on the orderbook</styled.h1>
        <styled.p textStyle="body.02" color="ink.text-subdued">
          {PROGRESS_COPY[state.step]}
        </styled.p>
      </Flex>
    </Content>
  );
}
