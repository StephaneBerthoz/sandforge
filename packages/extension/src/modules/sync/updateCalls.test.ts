import { describe, expect, it, vi } from 'vitest';
import { updateCallsKept, type UpdateCallKept } from './updateCalls.js';

const ROWS = [{ Id: '003000000000001AAA', ReportsToId: '003000000000002AAA' }];

/** What is kept of each update, told in order. */
function keeping() {
  const told: unknown[] = [];
  const line = Promise.resolve();
  const named = Promise.resolve();
  const keep = vi.fn((objectApiName: string, records: readonly unknown[]): UpdateCallKept => {
    told.push(['goes', objectApiName, records]);
    return {
      line,
      again: () => void told.push('again'),
      opened: (job) => {
        told.push(['opened', job]);
        return named;
      },
      answered: () => void told.push('answered'),
    };
  });
  return { told, line, named, keep, calls: updateCallsKept(keep) };
}

describe('the updates a writer sends, kept by its run', () => {
  it('are kept with their rows before they go, their line handed back, and let go once answered', async () => {
    const { told, line, calls } = keeping();

    await expect(calls.before('Contact', 'update', ROWS)).resolves.toBeUndefined();
    expect(told).toEqual([]);
    expect(calls.sending('Contact', 'update', 1)).toBe(line);
    calls.answered('Contact', 'update', []);

    expect(told).toEqual([['goes', 'Contact', ROWS], 'answered']);
    // Told once: a later answer of the object is of a call not kept.
    calls.answered('Contact', 'update', []);
    expect(told).toHaveLength(2);
  });

  it('say when they go once more, and as which job', async () => {
    const { told, named, calls } = keeping();
    await calls.before('Contact', 'update', ROWS);
    void calls.sending('Contact', 'update', 1);

    expect(calls.sending('Contact', 'update', 1)).toBeUndefined();
    expect(calls.opened('Contact', 'update', 1, '750000000000001AAA')).toBe(named);

    expect(told.slice(1)).toEqual(['again', ['opened', '750000000000001AAA']]);
  });

  it('stay kept when their answer was lost, and are let go when they never went', async () => {
    const lost = keeping();
    await lost.calls.before('Contact', 'update', ROWS);
    void lost.calls.sending('Contact', 'update', 1);
    lost.calls.broken('Contact', 'update', 1);
    // The writer answers its rows refused.
    lost.calls.answered('Contact', 'update', []);
    expect(lost.told).toEqual([['goes', 'Contact', ROWS]]);

    const unsent = keeping();
    await unsent.calls.before('Contact', 'update', ROWS);
    void unsent.calls.sending('Contact', 'update', 1);
    unsent.calls.unsent('Contact', 'update');
    expect(unsent.told).toEqual([['goes', 'Contact', ROWS], 'answered']);
  });

  it('are told from every other write, and from one the run has nothing to keep of', async () => {
    const { told, calls } = keeping();
    for (const operation of ['insert', 'upsert', 'delete'] as const) {
      await calls.before('Contact', operation, ROWS);
      expect(calls.sending('Contact', operation, 1)).toBeUndefined();
      expect(calls.opened('Contact', operation, 1, '750000000000001AAA')).toBeUndefined();
      calls.broken('Contact', operation, 1);
      calls.unsent('Contact', operation);
      calls.answered('Contact', operation, []);
    }
    expect(told).toEqual([]);

    const none = updateCallsKept(() => undefined);
    await none.before('Contact', 'update', ROWS);
    expect(none.sending('Contact', 'update', 1)).toBeUndefined();
    expect(() => none.answered('Contact', 'update', [])).not.toThrow();
  });
});
