/**
 * A button that approves a bitcoin transaction or a bitcoin message waits until the end
 * of what it approves was in the window (`useSeen`). These are the pages with one: each
 * asks for the end, draws it, and says why its button waits. The page with the words of a
 * Secret Key waits for the last word in the same way.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const APP = join(dirname(fileURLToPath(import.meta.url)), '../app');
const SHARED = 'features/shown-fee/';

const feeDialog = 'features/dialogs/transaction-action-dialog/increase-btc-fee-dialog.tsx';
const message = 'pages/rpc-sign-bip322-message/rpc-sign-bip322-message.tsx';
const psbt = 'features/psbt-signer/psbt-signer.tsx';
const secretKey = 'ui/components/secret-key/secret-key.tsx';
const wordsSeen = 'ui/components/secret-key/use-words-seen.ts';
const sendReview = 'pages/send/send-crypto-asset-form/form/btc/btc-send-form-confirmation.tsx';
const sendTransfer = 'pages/rpc-send-transfer/rpc-send-transfer.tsx';
const sendTransferActions = 'pages/rpc-send-transfer/use-rpc-send-transfer-actions.tsx';

const sources = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .filter(path => /\.tsx?$/u.test(path) && !/\.spec\.tsx?$/u.test(path))
  .filter(path => !path.startsWith(SHARED))
  .map(path => ({ path, source: readFileSync(join(APP, path), 'utf8') }));

it.each([
  [
    'asks whether the end was seen',
    'useSeen(',
    [feeDialog, message, psbt, sendReview, sendTransferActions, wordsSeen],
  ],
  ['draws the end', '<EndOfShown', [feeDialog, message, psbt, secretKey, sendReview, sendTransfer]],
  [
    'says why the button waits',
    'scrollToSee.',
    [feeDialog, message, psbt, secretKey, sendReview, sendTransfer],
  ],
])('every page that waits for the end %s, and no other does', (_, part, pages) => {
  const found = sources.filter(({ source }) => source.includes(part)).map(({ path }) => path);
  expect(found.sort()).toEqual([...pages].sort());
});
