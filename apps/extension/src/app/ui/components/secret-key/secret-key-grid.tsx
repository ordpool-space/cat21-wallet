import type { ReactNode, Ref } from 'react';

import { Grid } from 'leather-styles/jsx';

interface SecretKeyGridProps {
  children: ReactNode;
  // HACK -- Cat21: see `bringWordsIntoView` in secret-key.tsx.
  ref?: Ref<HTMLDivElement>;
}
export function SecretKeyGrid({ children, ref }: SecretKeyGridProps) {
  return (
    <Grid
      ref={ref}
      gridTemplateColumns={{
        base: 'repeat(1, minmax(160px, 1fr))',
        sm: 'repeat(2, minmax(170px, 1fr))',
        md: 'repeat(3, minmax(170px, 1fr))',
      }}
      rowGap="space.02"
      columnGap="space.02"
      // HACK -- Cat21: the room above the first word when the page scrolls to it.
      scrollMarginTop="space.03"
      // HACK -- Cat21: `EndOfShown` stands in it.
      position="relative"
    >
      {children}
    </Grid>
  );
}
