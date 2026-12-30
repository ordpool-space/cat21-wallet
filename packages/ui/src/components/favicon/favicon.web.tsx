/* HACK -- Cat21: no favicon service. Google's favicon endpoint would learn
   which site the user connects to; the approval screens name the site as text.
import { useState } from 'react';
*/

interface FaviconProps {
  origin: string;
  size?: 16 | 32 | 64;
}

/* HACK -- Cat21: no favicon service (see above).
export function Favicon({ origin, size = 16 }: FaviconProps) {
  const [hasError, setHasError] = useState(false);

  if (hasError) return null;

  return (
    <img
      src={`https://www.google.com/s2/favicons?domain=${origin}&sz=${size * getPixelRatio()}`}
      width={size}
      height={size}
      alt={`Favicon of ${origin}`}
      onError={() => setHasError(true)}
    />
  );
}

function getPixelRatio(): number {
  if (typeof window === 'undefined' || !window.devicePixelRatio) {
    return 2;
  }

  return window.devicePixelRatio;
}
*/
export function Favicon(_props: FaviconProps) {
  return null;
}
