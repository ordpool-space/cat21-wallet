import type { CatId } from 'ordpool-sdk/core';

import { getCat21OrdApiClient } from '@leather.io/services';

import { findCatByNumber } from '@shared/cat21/cat21-ord-cats';

/**
 * The cat number a form field holds: digits only, surrounding space ignored.
 * A cat is named by its number on every form ("Cat #N"); the cat id the
 * intent carries is looked up from it (`lookupCatIdByNumber`).
 */
export function parseCatNumberField(
  raw: string
): { ok: true; catNumber: number } | { ok: false; error: string } {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, error: 'Enter the cat number' };
  if (!/^\d{1,15}$/u.test(value)) return { ok: false, error: 'A cat number has digits only' };
  return { ok: true, catNumber: Number(value) };
}

/**
 * The cat id of the cat with number `catNumber`, from cat21-ord. A number
 * cat21-ord does not know reads "No cat with the number N"; a failed lookup
 * says so and is never shown as an unknown cat.
 */
export async function lookupCatIdByNumber(
  catNumber: number
): Promise<{ ok: true; catId: CatId } | { ok: false; error: string }> {
  try {
    const cat = await findCatByNumber(getCat21OrdApiClient(), catNumber);
    if (cat === null) return { ok: false, error: `No cat with the number ${catNumber}` };
    return { ok: true, catId: cat.catId };
  } catch {
    return { ok: false, error: 'The cat could not be looked up. Try again.' };
  }
}
