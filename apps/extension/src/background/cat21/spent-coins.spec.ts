import { describe, it } from 'vitest';

describe('the coins a broadcast spent, kept for the agent', () => {
  it.todo('a lagging read after a worker restart lists the coin: it stays blocked');
  it.todo('only a read that started after the broadcast and no longer lists the coin releases it');
  it.todo('a read of another account releases nothing');
  it.todo('an unclear outcome: released after 10 minutes when a fresh outspend read says unspent');
  it.todo('a coin that clearly went out is not released by the outspend read');
  it.todo('a failed outspend read releases nothing');
  it.todo('storage that cannot be read or written refuses, and is never read as empty');
});
