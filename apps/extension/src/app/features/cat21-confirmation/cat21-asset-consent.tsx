import { Flex, styled } from 'leather-styles/jsx';
import { type AssetConsent, type AssetConsentRequest, consentGiven } from 'ordpool-sdk/core';

interface Cat21AssetConsentProps {
  request: Pick<AssetConsentRequest, 'token' | 'statements'>;
  /** The confirmations the dialog holds; the box is ticked only when this request's token is among them. */
  consents: readonly AssetConsent[];
  onChange(consents: AssetConsent[]): void;
  /** The box stays as it is and takes no click. */
  isOff?: boolean;
}

/**
 * The confirmation of what leaves with a coin (the SDK's
 * `AssetConsentRequest`): one box, labelled with the request's statements
 * word for word, one line each. Its state is the dialog's `consents` and
 * nothing else, so it starts unticked, and a request with another token (the
 * fee or the coin changed what is built) shows unticked again. Ticking adds
 * the request's token, unticking removes it.
 */
export function Cat21AssetConsent({
  request,
  consents,
  onChange,
  isOff = false,
}: Cat21AssetConsentProps) {
  const checked = consentGiven(request, consents);
  const id = `cat21-asset-consent-${request.token}`;
  function toggle(next: boolean) {
    const others = consents.filter(consent => consent.token !== request.token);
    onChange(next ? [...others, { token: request.token }] : others);
  }
  return (
    <Flex gap="space.03" alignItems="flex-start" data-testid="cat21-asset-consent">
      <styled.input
        type="checkbox"
        id={id}
        checked={checked}
        disabled={isOff}
        onChange={event => toggle(event.target.checked)}
        mt="space.01"
        cursor="pointer"
        data-testid="cat21-asset-consent-checkbox"
      />
      <styled.label
        htmlFor={id}
        display="flex"
        flexDirection="column"
        gap="space.01"
        cursor="pointer"
      >
        {request.statements.map((statement, index) => (
          <styled.span
            key={index}
            textStyle="body.02"
            overflowWrap="anywhere"
            data-testid="cat21-asset-consent-statement"
          >
            {statement}
          </styled.span>
        ))}
      </styled.label>
    </Flex>
  );
}
