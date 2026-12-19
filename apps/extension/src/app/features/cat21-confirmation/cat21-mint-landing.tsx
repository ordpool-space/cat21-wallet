import { Flex, styled } from 'leather-styles/jsx';
import { type AssetConsent, consentGiven } from 'ordpool-sdk/core';

import { Cat21AssetConsent } from './cat21-asset-consent';
import type { FundingPreviewState, MintLanding } from './cat21-funding-notice.model';

/** A mint's landing, once its preview is in; null for every other state and action. */
export function mintLandingOf(state: FundingPreviewState): MintLanding | null {
  return 'picker' in state ? (state.mintLanding ?? null) : null;
}

/** Approve waits until every request of the landing is confirmed; information never holds it. */
export function mintLandingHoldsApprove(
  landing: MintLanding | null,
  consents: readonly AssetConsent[]
): boolean {
  return landing != null && landing.requests.some(request => !consentGiven(request, consents));
}

/** The confirmations the landing passes to the mint: the tokens of its ticked requests. */
export function mintLandingConsents(
  landing: MintLanding | null,
  consents: readonly AssetConsent[]
): AssetConsent[] {
  if (landing == null) return [];
  return landing.requests
    .filter(request => consentGiven(request, consents))
    .map(request => ({ token: request.token }));
}

interface Cat21MintLandingProps {
  landing: MintLanding;
  /** The confirmations the dialog holds (`Cat21AssetConsent`). */
  consents: readonly AssetConsent[];
  onChange(consents: AssetConsent[]): void;
}

/**
 * What the mint does with the funding coin's assets, before Approve, in the
 * SDK's words: the lines for what stays the wallet's own on the landing sat as
 * plain information (no box, never a gate), and, when anything on the coin
 * leaves the wallet (with the new cat, to another address, or to the miner as
 * fee), the refusal's sentence as a neutral line directly above one unticked
 * box per request (`Cat21AssetConsent`). Neither sits in a notice box.
 */
export function Cat21MintLanding({ landing, consents, onChange }: Cat21MintLandingProps) {
  if (landing.info.length === 0 && landing.requests.length === 0) return null;
  return (
    <Flex direction="column" gap="space.03">
      {landing.info.length > 0 ? (
        <Flex direction="column" gap="space.01" data-testid="cat21-mint-landing-info">
          {landing.info.map((line, index) => (
            <styled.p
              key={index}
              textStyle="body.02"
              color="ink.text-subdued"
              overflowWrap="anywhere"
              data-testid="cat21-mint-landing-info-line"
            >
              {line}
            </styled.p>
          ))}
        </Flex>
      ) : null}
      {landing.requests.length > 0 ? (
        <Flex direction="column" gap="space.02" data-testid="cat21-mint-landing-consent">
          {landing.message ? (
            <styled.p
              textStyle="body.02"
              overflowWrap="anywhere"
              data-testid="cat21-mint-landing-message"
            >
              {landing.message}
            </styled.p>
          ) : null}
          {landing.requests.map(request => (
            <Cat21AssetConsent
              key={request.token}
              request={request}
              consents={consents}
              onChange={onChange}
            />
          ))}
        </Flex>
      ) : null}
    </Flex>
  );
}
