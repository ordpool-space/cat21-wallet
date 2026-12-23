import { Flex, styled } from 'leather-styles/jsx';

import type { Sip9Asset } from '@leather.io/models';
import { Eye1ClosedIcon } from '@leather.io/ui';

import { CollectibleCard } from './collectible-card';

interface Sip9CardProps {
  item: Sip9Asset;
  onSelect?(asset: Sip9Asset): void;
}

/* HACK -- Cat21: the content of a collectible lies on a server its maker chose.
   The wallet asks only its own servers, so the tile shows the name. */
export function Sip9Card({ item, onSelect }: Sip9CardProps) {
  const tile = (
    <Flex
      width="100%"
      height="100%"
      bg="ink.background-secondary"
      flexDirection="column"
      justifyContent="center"
      alignItems="center"
      px="space.04"
      gap="space.02"
      textAlign="center"
    >
      <Eye1ClosedIcon />
      <styled.span textStyle="label.02" overflowWrap="anywhere">
        {item.name}
      </styled.span>
      <styled.span textStyle="caption.01" color="ink.text-subdued">
        The wallet loads no pictures from other servers
      </styled.span>
    </Flex>
  );
  return (
    <CollectibleCard>
      {onSelect ? (
        <styled.button type="button" onClick={() => onSelect(item)} width="100%" height="100%">
          {tile}
        </styled.button>
      ) : (
        tile
      )}
    </CollectibleCard>
  );
}
