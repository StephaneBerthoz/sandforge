import { describe, expect, it, vi } from 'vitest';
import { journalCallsOf, updateCallsOf } from './loadJournalCalls.js';
import type { LoadJournal } from './types.js';

/** A journal that keeps what it is told, in order. */
function journalTold(): LoadJournal & { told: unknown[] } {
  const told: unknown[] = [];
  return {
    told,
    sending: (objectApiName, rows, jobId) => {
      told.push(['sending', objectApiName, rows, ...(jobId !== undefined ? [jobId] : [])]);
      return Promise.resolve();
    },
    broken: (objectApiName, rows) => void told.push(['broken', objectApiName, rows]),
    created: (objectApiName, records) => told.push(['created', objectApiName, records]),
    writtenAs: () => undefined,
    unanswered: () => [],
    flush: async () => undefined,
    close: async () => undefined,
  };
}

const ROWS = [{ referenceId: 'Contact-000001' }, { referenceId: 'Contact-000002' }];

describe('journalCallsOf', () => {
  it('tells the journal of a call before it goes, then of what it created by the key of each row', () => {
    const journal = journalTold();
    const [onAnswered, onSending] = journalCallsOf(journal, 'Contact', ROWS);

    void onSending(2);
    onAnswered(0, [
      { id: '003000000000001AAA', success: true, errors: [] },
      { success: false, errors: ['REQUIRED_FIELD_MISSING'] },
    ]);

    expect(journal.told).toEqual([
      ['sending', 'Contact', 2],
      ['created', 'Contact', [['Contact-000001', '003000000000001AAA']]],
    ]);
  });

  it('tells the answer of a call that created nothing, for the journal to say it answered', () => {
    const journal = journalTold();
    const [onAnswered] = journalCallsOf(journal, 'Contact', ROWS);

    onAnswered(1, [{ success: false, errors: ['DUPLICATES_DETECTED'] }]);

    expect(journal.told).toEqual([['created', 'Contact', []]]);
  });

  it('reads the rows of a later call from its offset', () => {
    const journal = journalTold();
    const [onAnswered] = journalCallsOf(journal, 'Contact', ROWS);

    onAnswered(1, [{ id: '003000000000002AAA', success: true, errors: [] }]);

    expect(journal.told).toEqual([
      ['created', 'Contact', [['Contact-000002', '003000000000002AAA']]],
    ]);
  });

  it('keeps what a call of rows sent out of their order created in one line, each by the key of its own row', () => {
    const journal = journalTold();
    const rows = [...ROWS, { referenceId: 'Contact-000003' }];
    const [onAnswered] = journalCallsOf(journal, 'Contact', rows);

    onAnswered(
      0,
      [
        { id: '003000000000001AAA', success: true, errors: [] },
        { id: '003000000000003AAA', success: true, errors: [] },
      ],
      [0, 2],
    );

    expect(journal.told).toEqual([
      [
        'created',
        'Contact',
        [
          ['Contact-000001', '003000000000001AAA'],
          ['Contact-000003', '003000000000003AAA'],
        ],
      ],
    ]);
  });

  it("hands back the journal's promise of the call's line, for the writer to wait on before the call goes", async () => {
    // Put in the journal's queue and left there, the line of a call could
    // still be on its way to the disk as the call went: a load killed then
    // left a call no journal named.
    let written!: () => void;
    const line = new Promise<void>((resolve) => {
      written = resolve;
    });
    const journal = { ...journalTold(), sending: () => line };
    const [, onSending] = journalCallsOf(journal, 'Contact', ROWS);

    const said = onSending(2);

    expect(said).toBe(line);
    written();
    await expect(said).resolves.toBeUndefined();
  });

  it('names a Bulk API job by its id before it is closed, and a call that broke once it was out', async () => {
    const journal = journalTold();
    const [, , onUnanswered] = journalCallsOf(journal, 'Contact', ROWS);

    await onUnanswered.opened(2, '750000000000001AAA');
    onUnanswered.broken(1);

    expect(journal.told).toEqual([
      ['sending', 'Contact', 2, '750000000000001AAA'],
      ['broken', 'Contact', 1],
    ]);
  });

  it('does nothing without a journal', () => {
    const [onAnswered, onSending, onUnanswered] = journalCallsOf(undefined, 'Contact', ROWS);

    expect(() => {
      void onSending(2);
      void onUnanswered.opened(2, '750000000000001AAA');
      onUnanswered.broken(2);
      onAnswered(0, []);
    }).not.toThrow();
  });
});

describe('updateCallsOf', () => {
  it('keeps each update in the journal from before it goes until it answers', async () => {
    const rows = [{ Id: '003000000000001AAA', AccountId: '001000000000001AAA' }];
    const answered = vi.fn();
    const line = Promise.resolve();
    const updating = vi.fn(() => ({ line, again: vi.fn(), opened: vi.fn(), answered }));
    const [calls] = updateCallsOf({ ...journalTold(), updating });

    await calls?.before?.('Contact', 'update', rows);
    expect(calls?.sending('Contact', 'update', 1)).toBe(line);
    expect(updating).toHaveBeenCalledWith('Contact', rows);
    calls?.answered('Contact', 'update', []);
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it('is no hook without a journal, nor with one that keeps no update', () => {
    expect(updateCallsOf(undefined)).toEqual([]);
    expect(updateCallsOf(journalTold())).toEqual([]);
  });
});
