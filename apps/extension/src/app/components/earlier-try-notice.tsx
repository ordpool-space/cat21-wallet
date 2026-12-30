import { useId } from 'react';

import { SharedComponentsSelectors } from '@tests/selectors/shared-component.selectors';
import { Flex, styled } from 'leather-styles/jsx';

import { Callout } from '@leather.io/ui';

import type { NextSend, useEarlierTries } from '@app/query/bitcoin/transaction/use-earlier-tries';

const UNREADABLE = 'The wallet could not check whether an earlier transaction was sent.';
const SENT = 'The transaction was sent.';

const PAYMENT_MAY_BE_SENT =
  'The transaction may have been sent. Check your activity before you try again.';

const texts: Record<NextSend, { mayBeSent: string; box: string | null }> = {
  mint: {
    mayBeSent:
      'An earlier transaction to this address may have been sent. Check your activity before you mint again.',
    box: 'I know that this may be a second mint',
  },
  payment: {
    mayBeSent: PAYMENT_MAY_BE_SENT,
    box: 'I know that this may be a second payment',
  },
  signature: { mayBeSent: PAYMENT_MAY_BE_SENT, box: null },
};

interface EarlierTryNoticeProps {
  earlier: Pick<
    ReturnType<typeof useEarlierTries>,
    'found' | 'isTickNeeded' | 'isTicked' | 'onTick'
  >;
  next: NextSend;
}

/** Says before the button what is known of an earlier transaction, with the box to go on. */
export function EarlierTryNotice({ earlier, next }: EarlierTryNoticeProps) {
  const id = useId();
  const { found, isTickNeeded, isTicked, onTick } = earlier;
  const { mayBeSent, box } = texts[next];
  if (found === 'none') return null;
  if (found === 'sent') {
    return (
      <Callout variant="success" data-testid={SharedComponentsSelectors.EarlierTry}>
        {SENT}
      </Callout>
    );
  }
  return (
    <Callout variant="warning" data-testid={SharedComponentsSelectors.EarlierTry}>
      <styled.p>{found === 'unreadable' ? UNREADABLE : mayBeSent}</styled.p>
      {isTickNeeded && box !== null && (
        <Flex gap="space.03" alignItems="flex-start" mt="space.02">
          <styled.input
            type="checkbox"
            id={id}
            checked={isTicked}
            onChange={event => onTick(event.target.checked)}
            mt="space.01"
            cursor="pointer"
            data-testid={SharedComponentsSelectors.EarlierTryCheckbox}
          />
          <styled.label htmlFor={id} textStyle="body.02" cursor="pointer">
            {box}
          </styled.label>
        </Flex>
      )}
    </Callout>
  );
}
