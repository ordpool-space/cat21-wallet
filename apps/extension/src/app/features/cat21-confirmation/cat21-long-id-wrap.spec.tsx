// @vitest-environment jsdom
import { describe, it } from 'vitest';

/**
 * The SDK's sentences name a full 64-character id held to its neighbours by
 * non-breaking spaces (kept as the SDK sends them). Every element of the cat21
 * confirm dialog that renders such a sentence lets a long word break, so the
 * dialog never grows wider than the popup. The real popup's width is pinned by
 * the mainnet lane's `cat21-mint-landing-overflow.spec.ts`.
 */
describe('a long id in the SDK’s sentences wraps', () => {
  it.todo('the "Can’t fund this action" box’s sentence');
  it.todo('the asset notice’s sentence and its layout line');
  it.todo(
    'the coin list’s lines: dropped, list line, status notes, the reason a coin is not pickable'
  );
  it.todo('the dialog’s submit error');
});
