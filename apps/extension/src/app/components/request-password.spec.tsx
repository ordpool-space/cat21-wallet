import { describe, it } from 'vitest';

describe('a password that does not open the wallet', () => {
  it.todo('is called invalid only when its key does not open the stored Secret Key');
  it.todo('was not checked when no key could be derived, the worker ended or gave no answer');
  it.todo('is not blamed without a stored salt, and nothing is changed');
  it.todo('is not blamed for an entry that is damaged, empty or missing');
  it.todo('is not blamed when it opened the Secret Key and a step after it failed');
  it.todo('can be sent once more where that can help');
  it.todo('is in no log line, and neither is what it opens');
});
