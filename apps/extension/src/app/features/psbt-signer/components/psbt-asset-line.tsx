import { styled } from 'leather-styles/jsx';

import type { TextPart } from '../asset-texts';
import { ShortenedText } from './shortened-text';

/** A sentence about assets, each address in it shortened and open to a tap. */
export function PsbtAssetLine({ parts }: { parts: TextPart[] }) {
  return (
    <styled.span overflowWrap="anywhere">
      {parts.map((part, index) =>
        typeof part === 'string' ? part : <ShortenedText key={index} text={part.address} />
      )}
    </styled.span>
  );
}
