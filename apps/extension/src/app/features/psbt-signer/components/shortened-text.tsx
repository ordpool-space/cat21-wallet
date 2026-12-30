import { useState } from 'react';

import { styled } from 'leather-styles/jsx';
import { shortenIdentifier } from 'ordpool-sdk/core';

/** An address or an id shortened in the middle; a tap or a click opens it in full and closes it again. */
export function ShortenedText({ text }: { text: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const shortened = shortenIdentifier(text);
  if (shortened === text) return text;
  return (
    <styled.button
      type="button"
      display="inline"
      textAlign="left"
      textDecoration="underline"
      overflowWrap="anywhere"
      cursor="pointer"
      title={text}
      aria-expanded={isOpen}
      onClick={() => setIsOpen(!isOpen)}
    >
      {isOpen ? text : shortened}
    </styled.button>
  );
}
