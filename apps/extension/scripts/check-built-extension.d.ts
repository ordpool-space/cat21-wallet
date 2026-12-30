/** Types for the check of a built extension, read by `built-extension.spec.ts` and `spell-check.spec.ts`. */
export function checkBuiltExtension(folder: string): string[];
export function manifestProblems(folder: string, releaseKey?: string): string[];
export function saysNoSpellCheck(page: string): boolean;
