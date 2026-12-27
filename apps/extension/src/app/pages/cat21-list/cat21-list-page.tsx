import { Flex, styled } from 'leather-styles/jsx';

import { Content } from '@app/components/layout';

import { Cat21List } from './cat21-list';

/** The page "My cats": the cats of the active account, as the home tab shows them. */
export function Cat21ListPage() {
  return (
    <Content>
      <Flex direction="column" gap="space.05" px="space.05">
        <styled.h1 textStyle="heading.03">My cats</styled.h1>
        <styled.p textStyle="body.02" data-testid="cat21-list-intro">
          Your cats. Send one or list it for sale.
        </styled.p>
        <Cat21List emptyText="No cats in this account yet. Mint your first one from the home screen." />
      </Flex>
    </Content>
  );
}
