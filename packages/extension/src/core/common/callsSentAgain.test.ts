import { describe, expect, it } from 'vitest';

import { CallsSentAgain } from './callsSentAgain.js';

describe('the calls a run sends again', () => {
  it('counts what goes for a reason, and nothing of what goes for the first time', async () => {
    const again = new CallsSentAgain();
    again.went();
    await again.during('fields', async () => {
      again.went();
      again.went(4);
    });
    again.went();
    expect(again.list()).toEqual([{ why: 'fields', calls: 5 }]);
  });

  it('counts a call for the inner reason, and the next ones for the outer', async () => {
    const again = new CallsSentAgain();
    await again.during('fields', async () => {
      await again.during('lock', async () => again.went());
      again.went();
      again.went();
    });
    expect(again.list()).toEqual([
      { why: 'fields', calls: 2 },
      { why: 'lock', calls: 1 },
    ]);
  });

  it('is done with a reason whose send threw', async () => {
    const again = new CallsSentAgain();
    await expect(
      again.during('duplicateRule', async () => {
        throw new Error('stopped');
      }),
    ).rejects.toThrow('stopped');
    again.went();
    expect(again.list()).toEqual([]);
  });

  it('adds the calls a limit made smaller to those it counted, the most first', () => {
    const again = new CallsSentAgain();
    again.count('unreached', 2);
    again.count('limit');
    again.count('lock', 0);
    expect(again.list(3)).toEqual([
      { why: 'limit', calls: 4 },
      { why: 'unreached', calls: 2 },
    ]);
  });
});
