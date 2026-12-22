import { describe, it } from 'vitest';

describe('the agent coin read after a broadcast', () => {
  it.todo('is dropped after a sent transaction and after an unclear outcome');
  it.todo('stays after a clear refusal: nothing went out');
  it.todo('a read in flight at the drop does not put the old state back');
  it.todo('a read after the drop does not join a scan started before it');
  it.todo('a broadcast of the popup drops it, asked by our own extension pages only');
});
