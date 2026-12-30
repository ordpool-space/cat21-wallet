import { useNavigate } from 'react-router';

import { useQueries } from '@tanstack/react-query';
import { Flex, styled } from 'leather-styles/jsx';

import { catsNotListedSentence, serverFor } from '@leather.io/models';
import { getCat21OrdApiClient } from '@leather.io/services';
import { Button } from '@leather.io/ui';

import { catThumbnailSrc, fetchCatById, fetchCatIdsAtAddress } from '@shared/cat21/cat21-ord-cats';
import { RouteUrls } from '@shared/route-urls';

import { useMadeFor } from '@app/common/made-for';
import { ErrorLabel } from '@app/components/error-label';
import { truncateMiddle } from '@app/features/cat21-confirmation/cat21-funding-notice.model';
import { useCurrentAccountId } from '@app/store/accounts/account';
import { useNativeSegwitAccountIndexAddressIndexZero } from '@app/store/accounts/blockchain/bitcoin/native-segwit-account.hooks';
import { useCurrentAccountTaprootPayer } from '@app/store/accounts/blockchain/bitcoin/taproot-account.hooks';
import { useCurrentNetworkState } from '@app/store/networks/networks.hooks';

import { catCardHeading, mergeAccountCats } from './cat21-list-cats';

interface Cat21ListProps {
  /** For an account without cats. Only the page can point to the home screen. */
  emptyText: string;
}

/**
 * The cats of the active account, from cat21-ord, with Send and List for sale
 * per cat: the page "My cats" and the tab of the home screen both show it. The
 * buttons deep-link the form pages with `prefilledCatNumber` (and
 * `prefilledPaymentAddress` for List for sale) in `location.state`.
 *
 * Read-only at this layer: all mutating flows still route through
 * the existing form → confirm → SDK-gate → sign → broadcast pipeline.
 *
 * Each card leads with the cat's image (drawn locally from the cat's
 * cat21-ord data) and "Cat #N"; its cat id (the mint txid) follows,
 * shortened, as muted text.
 */
export function Cat21List({ emptyText }: Cat21ListProps) {
  const { chain } = useCurrentNetworkState();
  // Without a cat21-ord no address is asked for, so the list never reads as an account
  // without cats.
  if (serverFor('cat21-ord', chain.bitcoin.bitcoinNetwork) === null) {
    return (
      <styled.p textStyle="body.02" data-testid="cat21-list-no-network">
        {catsNotListedSentence}
      </styled.p>
    );
  }
  return <CatsOfAccount emptyText={emptyText} />;
}

/** A cat at the payment address can't be sent from here, loaded or not. */
function notLoadedText(movable: boolean) {
  return movable
    ? 'This cat could not be loaded, so it can’t be sent or listed.'
    : 'This cat could not be loaded.';
}

function CatsOfAccount({ emptyText }: Cat21ListProps) {
  const navigate = useNavigate();
  const currentAccount = useCurrentAccountId();
  const madeFor = useMadeFor();
  const network = useCurrentNetworkState().chain.bitcoin.bitcoinNetwork;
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
  // confirm dialog, which shows them at once and reads for itself where the cat is.
  const catQueries = useQueries({
    queries: cats.map(({ catId }) => ({
      queryKey: ['cat21-ord-cat', network, catId],
      queryFn: () => fetchCatById(getCat21OrdApiClient(), catId),
      staleTime: 30_000,
    })),
  });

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
        {emptyText}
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
                      state: { prefilledCatNumber: catNumber, madeFor },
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
                        madeFor,
                      },
                    })
                  }
                >
                  List for sale
                </Button>
              </Flex>
            ) : (
              <styled.p textStyle="caption.01" data-testid={`cat21-list-payment-address-${catId}`}>
                At your payment address: it can’t be sent or listed from here.
              </styled.p>
            )}
            {catQuery?.isError ? (
              <Flex
                alignItems="center"
                gap="space.02"
                data-testid={`cat21-list-cat-error-${catId}`}
              >
                <ErrorLabel>{notLoadedText(movable)}</ErrorLabel>
                <Button variant="ghost" type="button" onClick={() => void catQuery.refetch()}>
                  Retry
                </Button>
              </Flex>
            ) : null}
          </Flex>
        );
      })}
    </Flex>
  );
}
