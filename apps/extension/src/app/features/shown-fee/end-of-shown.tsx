import type { Ref } from 'react';

import { Box, type BoxProps, styled } from 'leather-styles/jsx';

/** Why a button waits for `useSeen`, by what the person has to see first. */
export const scrollToSee = {
  request: 'Scroll down to see the whole request.',
  transaction: 'Scroll down to see the whole transaction.',
  words: 'Scroll down to see all words.',
};

interface EndOfShownProps extends Omit<BoxProps, 'end'> {
  /** `setEnd` of `useSeen`. */
  end: Ref<HTMLDivElement>;
}

/**
 * The end of what has to be seen: a point that takes no room, right below the `bottom`
 * of the positioned element it stands in, so the last line above it is whole in the
 * window by then.
 */
export function EndOfShown({ end, ...edge }: EndOfShownProps) {
  return <Box ref={end} position="absolute" height="1px" width="1px" mb="-1px" {...edge} />;
}

interface WaitsForEndProps {
  /** The button names it as its description. */
  id: string;
  /** The sentence; `null` when the button does not wait for the end. */
  text: string | null;
}

/** Why the button beside it is off while the end was not in the window. */
export function WaitsForEnd({ id, text }: WaitsForEndProps) {
  if (text === null) return null;
  return (
    <styled.p textStyle="caption.01" width="100%" id={id} data-testid="scroll-to-see">
      {text}
    </styled.p>
  );
}
