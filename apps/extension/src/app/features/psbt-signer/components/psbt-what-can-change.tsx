import { SendCryptoAssetSelectors } from '@tests/selectors/send.selectors';
import { Stack, styled } from 'leather-styles/jsx';
import { type AssetConsent, shortenIdentifier } from 'ordpool-sdk/core';

import { Button, Callout } from '@leather.io/ui';
import { createMoney } from '@leather.io/utils';

import { formatCurrency } from '@app/common/currency-formatter';
import { Cat21AssetConsent } from '@app/features/cat21-confirmation/cat21-asset-consent';

import { assetsText, infoText } from '../asset-texts';
import { useAmountText } from '../hooks/use-amount-text';
import { type WhatCanChange, openText } from '../what-can-change';
import { PsbtAssetLine } from './psbt-asset-line';

function outputAmountText(amount: bigint): string {
  return formatCurrency(createMoney(Number(amount), 'BTC'));
}

interface PsbtWhatCanChangeProps {
  change: WhatCanChange;
  given: readonly AssetConsent[];
  onChange(consents: AssetConsent[]): void;
  /** Confirm was pressed, so the boxes take no click. */
  isOff: boolean;
  /** Whether the content of a coin was not read and can be read again. */
  isUnread(outpoint: string): boolean;
  /** Reads the content of the coins whose content was not read once more. */
  onTryAgain(): void;
}

/**
 * Where the assets of the coins go, and what others can change after signing:
 * one checkbox per coin whose assets leave the account or may leave it, and in a
 * neutral tone what goes to another account or sits on a coin that is not signed.
 */
export function PsbtWhatCanChange({
  change: { assets, info, open },
  given,
  onChange,
  isOff,
  isUnread,
  onTryAgain,
}: PsbtWhatCanChangeProps) {
  const amountText = useAmountText();
  return (
    <>
      {open !== null || assets.length > 0 ? (
        <Callout variant="warning">
          <Stack gap="space.03" data-testid={SendCryptoAssetSelectors.PsbtCanChange}>
            {open ? (
              <styled.span overflowWrap="anywhere">{openText(open, outputAmountText)}</styled.span>
            ) : null}
            {assets.map(risk => {
              const { lines, statement } = assetsText(risk, {
                formatAmount: amountText,
                shorten: shortenIdentifier,
              });
              const request = { token: risk.token, statements: [statement] };
              return (
                <Stack key={risk.token} gap="space.02">
                  {lines.map((parts, index) => (
                    <PsbtAssetLine key={index} parts={parts} />
                  ))}
                  <Cat21AssetConsent
                    request={request}
                    consents={given}
                    onChange={onChange}
                    isOff={isOff}
                  />
                  {isUnread(risk.outpoint) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      alignSelf="flex-start"
                      disabled={isOff}
                      onClick={onTryAgain}
                      data-testid={SendCryptoAssetSelectors.PsbtReadContentAgain}
                    >
                      Try again
                    </Button>
                  ) : null}
                </Stack>
              );
            })}
          </Stack>
        </Callout>
      ) : null}
      {info.length > 0 ? (
        <Callout>
          <Stack gap="space.02" data-testid={SendCryptoAssetSelectors.PsbtAssetsInfo}>
            {info.flatMap(coin =>
              infoText(coin).map((parts, index) => (
                <PsbtAssetLine key={`${coin.position}-${index}`} parts={parts} />
              ))
            )}
          </Stack>
        </Callout>
      ) : null}
    </>
  );
}
