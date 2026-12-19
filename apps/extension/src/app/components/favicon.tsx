/* HACK -- Cat21: no favicon service. Google's favicon endpoint would learn
   which site the user connects to; the approval screens name the site as text.
import { useState } from 'react';
*/

interface FaviconProps {
  origin: string;
}

/* HACK -- Cat21: no favicon service (see above).
export function Favicon({ origin }: FaviconProps) {
  const [hasError, setHasError] = useState(false);
  if (hasError) return null;
  return (
    <img
      src={`https://www.google.com/s2/favicons?domain=${origin}`}
      onError={() => setHasError(true)}
    />
  );
}
*/
export function Favicon(_props: FaviconProps) {
  return null;
}
