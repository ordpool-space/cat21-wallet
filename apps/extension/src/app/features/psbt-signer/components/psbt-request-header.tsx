import { Flex, styled } from 'leather-styles/jsx';

import { Flag } from '@leather.io/ui';

import { Favicon } from '@app/components/favicon';

interface PsbtRequestHeaderProps {
  name?: string;
  origin: string;
}
export function PsbtRequestHeader({ name, origin }: PsbtRequestHeaderProps) {
  const displayName = name ?? origin;
  const caption = displayName ? `Requested by ${displayName}` : null;

  return (
    <Flex flexDirection="column" mb="space.05" width="100%">
      <styled.h1 mb="space.04" textStyle="heading.03">
        {/* HACK -- Cat21: one line, so that the first amount stands above the buttons. Upstream:
        Approve
        <br />
        transaction */}
        Approve transaction
      </styled.h1>
      {/* HACK -- Cat21: the advice stands at the end (PsbtRequestAdvice), so that the first amount
          is in a window of 600 px. Upstream has it here. */}
      {caption && (
        <Flag img={<Favicon origin={origin} />} pl="space.02" width="100%">
          <styled.span textStyle="label.02" wordBreak="break-word">
            {caption}
          </styled.span>
        </Flag>
      )}
    </Flex>
  );
}

/** HACK -- Cat21: upstream says this below the heading. */
export function PsbtRequestAdvice() {
  return (
    <styled.p textStyle="body.02">
      Please review the recipient address, amount, and associated fees. Authorize only transactions
      you fully understand.
    </styled.p>
  );
}
