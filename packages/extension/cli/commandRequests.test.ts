import { describe, expect, it, vi } from 'vitest';

import { readOnce } from '../src/core/connection/readOnce.js';
import { commandRequests, countedCommand, countedCommandReadingOnce } from './commandRequests.js';

describe('commandRequests', () => {
  it('is one count for a line of a command, across its awaits, and another for the next', async () => {
    const line = (): Promise<number> =>
      countedCommand(async () => {
        commandRequests().add(2);
        await Promise.resolve();
        commandRequests().add(1);
        return commandRequests().sent();
      });

    expect(await line()).toBe(3);
    expect(await line()).toBe(3);
  });

  it('counts apart, for one that asks outside a counted line', () => {
    commandRequests().add(5);

    expect(commandRequests().sent()).toBe(0);
  });

  it('asks the org again for what a line that writes reads twice, and once for one that only masks or reads', async () => {
    const read = vi.fn(() => Promise.resolve('what runs'));
    const twice = async (): Promise<void> => {
      await readOnce('what runs', read);
      await readOnce('what runs', read);
    };

    await countedCommand(twice);
    expect(read).toHaveBeenCalledTimes(2);
    read.mockClear();
    await countedCommandReadingOnce(twice);
    expect(read).toHaveBeenCalledTimes(1);
  });
});
