import { useNavigate } from 'react-router';

import { useQueries } from '@tanstack/react-query';
import { Flex, styled } from 'leather-styles/jsx';

import { getCat21OrdApiClient } from '@leather.io/services';
import { Button } from '@leather.io/ui';

import { catThumbnailSrc, fetchCatById, fetchCatIdsAtAddress } from '@shared/cat21/cat21-ord-cats';
import { RouteUrls } from '@shared/route-urls';

import { ErrorLabel } from '@app/components/error-label';
import { Content } from '@app/components/layout';
import { truncateMiddle } from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useNativeSegwitAccountIndexAddressIndexZero } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';
import { useCurrentNetwork } from '@app/store/networks/networks.selectors';

import { catCardHeading, mergeAccountCats } from './cat21-list-cats';

/**
 * "My cats" list page (iter 13f). Queries the active
 * account's cats from cat21-ord and surfaces Send / List-for-sale
 * action buttons per cat. Buttons deep-link the iter-13d/e form
 * pages with `prefilledCatNumber` (and `prefilledPaymentAddress` for
 * List for sale) in `location.state`.
 *
 * Read-only at this layer: all mutating flows still route through
 * the existing form → confirm → SDK-gate → sign → broadcast pipeline.
 *
 * Each card leads with the cat's image (drawn locally from the cat's
 * cat21-ord data) and "Cat #N"; its cat id (the mint txid) follows,
 * shortened, as muted text.
 */
export function Cat21ListPage() {
  const navigate = useNavigate();
  const currentAccount = useCurrentAccountId();
  const network = useCurrentNetwork().chain.bitcoin.bitcoinNetwork;
  const paymentAddress = useNativeSegwitAccountIndexAddressIndexZero(currentAccount);
  // The ordinals (Taproot) address, where the wallet receives cats and the
  // only address transfer and ask spend a cat from.
  const createTaprootPayer = useCurrentAccountTaprootPayer();
  const ordinalsAddress = createTaprootPayer?.({ addressIndex: 0, changeIndex: 0 }).payment.address;

  // Both addresses of the account: a cat can sit at either.
  const [ordinalsQuery, paymentQuery] = useQueries({
    queries: [ordinalsAddress, paymentAddress].map(address => ({
      queryKey: ['cat21-ord-address-cat21s', network, address],
      queryFn: () => {
        if (address == null) throw new Error('address not yet derived');
        return fetchCatIdsAtAddress(getCat21OrdApiClient(), address);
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
  const cats = mergeAccountCats(ordinalsQuery.data ?? [], paymentQuery.data ?? []);
  // Each cat's own record, for its number and image. Same query key as the
  // confirm dialog, so opening a cat's action reuses what the list loaded.
  const catQueries = useQueries({
    queries: cats.map(({ catId }) => ({
      queryKey: ['cat21-ord-cat', network, catId],
      queryFn: () => fetchCatById(getCat21OrdApiClient(), catId),
      staleTime: 30_000,
    })),
  });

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
        {cats.map(({ catId, movable }, idx) => {
          const catQuery = catQueries[idx];
          const cat = catQuery?.data;
          const imageSrc = cat ? catThumbnailSrc(cat) : undefined;
          const catNumber = cat?.number ?? null;
          return (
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
              <Flex gap="space.03" alignItems="center">
                {imageSrc ? (
                  <styled.img
                    src={imageSrc}
                    alt=""
                    width="48px"
                    height="48px"
                    borderRadius="xs"
                    backgroundColor="ink.background-secondary"
                    data-testid={`cat21-list-cat-image-${catId}`}
                  />
                ) : null}
                <Flex direction="column" gap="space.00" minWidth="0">
                  <styled.p textStyle="label.01" data-testid={`cat21-list-cat-name-${catId}`}>
                    {catCardHeading(cat?.number ?? null)}
                  </styled.p>
                  {/* The cat id shortened in the middle, the full id on hover (FAMILY_UX),
                      in the identifier face (FORM-CONCEPT "Identifiers"). */}
                  <styled.code
                    textStyle="caption.01"
                    fontFamily="'Fira Code', monospace"
                    color="ink.text-subdued"
                    title={catId}
                    data-testid={`cat21-list-cat-id-${catId}`}
                  >
                    {truncateMiddle(catId)}
                  </styled.code>
                </Flex>
              </Flex>
              {movable ? (
                // The two actions share the card's width and wrap rather than
                // run past its edge on a narrow popup.
                <Flex gap="space.02" flexWrap="wrap">
                  <Button
                    variant="outline"
                    flex="1 1 auto"
                    type="button"
                    disabled={catNumber === null}
                    data-testid={`cat21-list-transfer-${catId}`}
                    onClick={() =>
                      void navigate(RouteUrls.Cat21Transfer, {
                        state: { prefilledCatNumber: catNumber },
                      })
                    }
                  >
                    Send
                  </Button>
                  <Button
                    variant="outline"
                    flex="1 1 auto"
                    type="button"
                    disabled={catNumber === null}
                    data-testid={`cat21-list-list-${catId}`}
                    onClick={() =>
                      void navigate(RouteUrls.Cat21CreateAsk, {
                        state: {
                          prefilledCatNumber: catNumber,
                          prefilledPaymentAddress: paymentAddress,
                        },
                      })
                    }
                  >
                    List for sale
                  </Button>
                  {catQuery?.isError ? (
                    <Flex
                      width="100%"
                      alignItems="center"
                      gap="space.02"
                      data-testid={`cat21-list-cat-error-${catId}`}
                    >
                      <ErrorLabel>
                        This cat could not be loaded, so it can’t be sent or listed.
                      </ErrorLabel>
                      <Button variant="ghost" type="button" onClick={() => void catQuery.refetch()}>
                        Retry
                      </Button>
                    </Flex>
                  ) : null}
                </Flex>
              ) : (
                <styled.p
                  textStyle="caption.01"
                  data-testid={`cat21-list-payment-address-${catId}`}
                >
                  At your payment address: it can’t be sent or listed from here.
                </styled.p>
              )}
            </Flex>
          );
        })}
      </Flex>
    );
  }

  return (
    <Content>
      <Flex direction="column" gap="space.05" px="space.05">
        <styled.h1 textStyle="heading.03">My cats</styled.h1>
        <styled.p textStyle="body.02" data-testid="cat21-list-intro">
          Your cats. Send one or list it for sale.
        </styled.p>
        {renderBody()}
      </Flex>
    </Content>
  );
}
