import { useNavigate } from 'react-router';

import { useQueries } from '@tanstack/react-query';
import { Flex, styled } from 'leather-styles/jsx';

import { getCat21OrdApiClient } from '@leather.io/services';
import { Button } from '@leather.io/ui';

import { RouteUrls } from '@shared/route-urls';

import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import { truncateMiddle } from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useNativeSegwitAccountIndexAddressIndexZero } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';

import { mergeAccountCats } from './cat21-list-cats';

/**
 * "My CAT-21 cats" list page (iter 13f). Queries the active
 * account's cats from cat21-ord and surfaces Transfer / List-for-sale
 * action buttons per cat. Buttons deep-link the iter-13d/e form
 * pages with `prefilledCatId` (and `prefilledPaymentAddress` for
 * Create-Offer) in `location.state`.
 *
 * Read-only at this layer — all mutating flows still route through
 * the existing form → confirm → SDK-gate → sign → broadcast pipeline.
 *
 * The page deliberately does not try to render cat IMAGES (would
 * require recursive ord content fetching + sandboxing); a textual
 * row with the truncated cat id is enough to make the actions
 * reachable. A future iteration can plug in `mooncat-parser` from
 * `ordpool-parser` for the SVG render.
 */
export function Cat21ListPage() {
  const navigate = useNavigate();
  const currentAccount = useCurrentAccountId();
  const paymentAddress = useNativeSegwitAccountIndexAddressIndexZero(currentAccount);
  // The ordinals (Taproot) address, where the wallet receives cats and the
  // only address transfer and listing spend a cat from.
  const createTaprootPayer = useCurrentAccountTaprootPayer();
  const ordinalsAddress = createTaprootPayer?.({ addressIndex: 0, changeIndex: 0 }).payment.address;
  const cat21OrdClient = getCat21OrdApiClient();

  // Both addresses of the account: a cat can sit at either.
  const [ordinalsQuery, paymentQuery] = useQueries({
    queries: [ordinalsAddress, paymentAddress].map(address => ({
      queryKey: ['cat21-ord-address-cat21s', address],
      queryFn: () => {
        if (address == null) throw new Error('address not yet derived');
        return cat21OrdClient.fetchAddressCat21s(address);
      },
      enabled: address != null,
      staleTime: 30_000,
    })),
  });
  // An account without Taproot keys (a Ledger with native-segwit keys only)
  // has no ordinals address; its query stays disabled, and a disabled query
  // reads as pending forever, so only the queries that run are waited for.
  const isPending = (ordinalsAddress != null && ordinalsQuery.isPending) || paymentQuery.isPending;
  const isError = ordinalsQuery.isError || paymentQuery.isError;
  function refetch() {
    void ordinalsQuery.refetch();
    void paymentQuery.refetch();
  }
  const cats = mergeAccountCats(ordinalsQuery.data?.cats ?? [], paymentQuery.data?.cats ?? []);

  function renderBody() {
    if (paymentAddress == null) {
      return (
        <styled.p textStyle="body.02" data-testid="cat21-list-no-address">
          No native-segwit address derived yet.
        </styled.p>
      );
    }
    if (isPending) {
      return (
        <styled.p textStyle="body.02" data-testid="cat21-list-loading">
          Loading cats…
        </styled.p>
      );
    }
    if (isError) {
      return (
        <Flex direction="column" gap="space.02" data-testid="cat21-list-error">
          <ErrorLabel>Could not reach cat21-ord. Try again.</ErrorLabel>
          <Button variant="outline" onClick={refetch} type="button">
            Retry
          </Button>
        </Flex>
      );
    }
    if (cats.length === 0) {
      return (
        <styled.p textStyle="body.02" data-testid="cat21-list-empty">
          No cats in this account yet. Mint your first one from the home screen.
        </styled.p>
      );
    }
    return (
      <Flex direction="column" gap="space.03" data-testid="cat21-list-rows">
        {cats.map(({ catId, movable }) => (
          <Flex
            key={catId}
            direction="column"
            gap="space.02"
            p="space.03"
            borderColor="ink.border-default"
            borderWidth="1px"
            borderRadius="xs"
            data-testid={`cat21-list-card-${catId}`}
          >
            {/* The id shortened in the middle, the full id on hover (FAMILY_UX). */}
            <styled.code
              textStyle="label.02"
              title={catId}
              data-testid={`cat21-list-cat-id-${catId}`}
            >
              {truncateMiddle(catId)}
            </styled.code>
            {movable ? (
              // The two actions share the card's width and wrap rather than
              // run past its edge on a narrow popup.
              <Flex gap="space.02" flexWrap="wrap">
                <Button
                  variant="outline"
                  flex="1 1 auto"
                  type="button"
                  data-testid={`cat21-list-transfer-${catId}`}
                  onClick={() =>
                    void navigate(RouteUrls.Cat21Transfer, {
                      state: { prefilledCatId: catId },
                    })
                  }
                >
                  Transfer
                </Button>
                <Button
                  variant="outline"
                  flex="1 1 auto"
                  type="button"
                  data-testid={`cat21-list-list-${catId}`}
                  onClick={() =>
                    void navigate(RouteUrls.Cat21CreateOffer, {
                      state: {
                        prefilledCatId: catId,
                        prefilledPaymentAddress: paymentAddress,
                      },
                    })
                  }
                >
                  List for sale
                </Button>
              </Flex>
            ) : (
              <styled.p textStyle="caption.01" data-testid={`cat21-list-payment-address-${catId}`}>
                At your payment address: no transfer or listing from here.
              </styled.p>
            )}
          </Flex>
        ))}
      </Flex>
    );
  }

  return (
    <Content>
      <Flex direction="column" gap="space.05" px="space.05">
        <styled.h1 textStyle="heading.03">My CAT-21 cats</styled.h1>
        <styled.p textStyle="body.02">
          Cats held by this account, sourced from cat21-ord. Pick an action per cat to start a
          manual transfer or listing.
        </styled.p>
        {renderBody()}
      </Flex>
    </Content>
  );
}
