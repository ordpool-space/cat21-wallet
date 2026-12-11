/* HACK -- Cat21: no favicon service; the tile shows the requesting site's
   first letter, drawn locally.
import { css } from 'leather-styles/css';
*/
import { Box } from 'leather-styles/jsx';

/* HACK -- Cat21: no favicon service (see above).
import { Favicon } from '@leather.io/ui';
*/

interface FaviconDisplayerProps {
  requester: string;
}

/** The first letter of the requesting site's host name, or of the text given. */
export function requesterInitial(requester: string): string {
  const host = URL.canParse(requester) ? new URL(requester).hostname : requester;
  return host
    .replace(/^www\./u, '')
    .charAt(0)
    .toUpperCase();
}

export function FaviconDisplayer({ requester }: FaviconDisplayerProps) {
  return (
    <Box
      bg="ink.background-primary"
      p="space.04"
      borderRadius="lg"
      display="inline-block"
      borderColor="ink.border-default"
      borderWidth="1px"
      width="72px"
      height="72px"
    >
      {/* HACK -- Cat21: no favicon service (see above).
      <Box className={css({ transform: 'scale(0.9)' })}>
        <Favicon origin={requester} size={64 as any} />
      </Box>
      */}
      <Box
        width="100%"
        height="100%"
        display="flex"
        alignItems="center"
        justifyContent="center"
        textStyle="heading.03"
        data-testid="requester-initial"
      >
        {requesterInitial(requester)}
      </Box>
    </Box>
  );
}
