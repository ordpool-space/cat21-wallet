import { noBreakSpace } from '@app/common/no-break-space';

/** A cat of the account as "My cats" lists it. */
interface AccountCat {
  catId: string;
  /**
   * True when the cat sits at the account's ordinals (Taproot) address, the
   * only address the wallet offers transfer and listing from: the transfer
   * builds the cat input from that address and refuses any other
   * (`cat-not-at-ordinals-address`).
   */
  movable: boolean;
}

/**
 * The account's cats from both of its addresses, as cat21-ord's address index
 * lists them: the ordinals address first (where the wallet receives cats),
 * then the payment address (a mint or a send whose recipient is the payment
 * address puts a cat there). A cat sits on exactly one outpoint, so a cat id
 * listed at both addresses during an index update is one cat; it is listed
 * once, as the ordinals-address cat.
 */
export function mergeAccountCats(
  ordinalsAddressCats: readonly string[],
  paymentAddressCats: readonly string[]
): AccountCat[] {
  const seen = new Set<string>();
  const cats: AccountCat[] = [];
  for (const catId of ordinalsAddressCats) {
    if (seen.has(catId)) continue;
    seen.add(catId);
    cats.push({ catId, movable: true });
  }
  for (const catId of paymentAddressCats) {
    if (seen.has(catId)) continue;
    seen.add(catId);
    cats.push({ catId, movable: false });
  }
  return cats;
}

/**
 * A card's heading: "Cat #N" with the number cat21-ord reported for the cat
 * (FAMILY_UX names a cat by its number). Without that number (still loading,
 * or cat21-ord unreachable) the heading is "Cat", never a guessed number.
 */
export function catCardHeading(catNumber: number | null): string {
  return catNumber == null ? 'Cat' : `Cat${noBreakSpace}#${catNumber}`;
}
