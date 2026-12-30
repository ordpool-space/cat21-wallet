import { styled } from 'leather-styles/jsx';
import type { AssetConsent, AssetConsentRequest, CoinLinkFor } from 'ordpool-sdk/core';

import { Cat21SentenceCounts } from './cat21-counted-list';
import { ConsentBox } from './consent-box';
import { canBeConfirmed, unreadCoinSentence } from './counted-assets';

interface Cat21AssetConsentProps {
  request: Pick<
    AssetConsentRequest,
    'token' | 'outpoint' | 'statementDetails' | 'moreRareSats' | 'unchecked'
  >;
  linkFor: CoinLinkFor;
  consents: readonly AssetConsent[];
  onChange(consents: AssetConsent[]): void;
}

/**
 * The confirmation of what leaves with a coin (the SDK's `AssetConsentRequest`), as one
 * box with the request's statements. A request with another token (the fee or the coin
 * changed what is built) shows unticked again.
 *
 * The list behind every count of the statements stands above the box, so what
 * is ticked can be looked up first. Of more rare sats than the scan lists, the listed
 * ones stand there and the statement says "more than". Any other count without its
 * whole list gets no box (`canBeConfirmed`): the coin reads as one that was not read.
 */
export function Cat21AssetConsent({
  request,
  linkFor,
  consents,
  onChange,
}: Cat21AssetConsentProps) {
  if (!canBeConfirmed(request)) {
    return (
      <styled.p textStyle="body.02" data-testid="cat21-asset-consent-unread">
        {unreadCoinSentence(request.outpoint)}
      </styled.p>
    );
  }
  return (
    <>
      <Cat21SentenceCounts
        counts={request.statementDetails.flatMap(statement => statement.counts)}
        linkFor={linkFor}
        testId="cat21-asset-consent-count"
      />
      <ConsentBox
        request={{
          token: request.token,
          statements: request.statementDetails.map(statement => statement.text),
        }}
        consents={consents}
        onChange={onChange}
      />
    </>
  );
}
