import { useState } from 'react';

import { HStack, Stack, styled } from 'leather-styles/jsx';

import { Button, Callout } from '@leather.io/ui';

import { otherWalletTexts, otherWalletTicks } from '@app/common/wallet-change-texts';

interface ConfirmOtherWalletProps {
  is: keyof typeof otherWalletTexts;
  onKeep(): void;
  onGoOn(): void;
}

/** Asked before another wallet takes the place of the stored one. Nothing has changed yet. */
export function ConfirmOtherWallet({ is, onKeep, onGoOn }: ConfirmOtherWalletProps) {
  const [ticked, setTicked] = useState({ secretKey: false, password: false });

  function tick(name: keyof typeof ticked) {
    return (
      <styled.label>
        <HStack gap="space.03">
          <input
            type="checkbox"
            checked={ticked[name]}
            onChange={event => setTicked({ ...ticked, [name]: event.target.checked })}
          />
          <styled.span textStyle="caption.01">{otherWalletTicks[name]}</styled.span>
        </HStack>
      </styled.label>
    );
  }

  return (
    <Stack gap="space.05">
      <Callout variant="warning">{otherWalletTexts[is]}</Callout>
      {tick('secretKey')}
      {tick('password')}
      <HStack gap="space.03" flexWrap="wrap">
        <Button flexGrow={1} variant="outline" autoFocus onClick={onKeep}>
          Keep the stored wallet
        </Button>
        <Button flexGrow={1} disabled={!ticked.secretKey || !ticked.password} onClick={onGoOn}>
          Remove and restore
        </Button>
      </HStack>
    </Stack>
  );
}
