/**
 * U+00A0, between a number and its unit or word ("5 sat/vB", "Cat #1385",
 * "191 vB"), so a line never breaks inside one (HQ FORM-CONCEPT.md, "Numbers
 * never break"). Sat amounts get theirs from the SDK's `formatSatAmount`.
 */
export const noBreakSpace = String.fromCharCode(0xa0);
