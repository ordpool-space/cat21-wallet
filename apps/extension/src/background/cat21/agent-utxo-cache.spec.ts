import { describe, it } from 'vitest';

describe('createAgentUtxoCache', () => {
  it.todo('hands out the last successful read for 30 s');
  it.todo('reads again after 30 s');
  it.todo('after a failed read, rejects and never hands out the earlier state');
});
