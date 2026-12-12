import { describe, expect, it } from 'vitest';
import { journalCallsOf } from './loadJournalCalls.js';
import type { LoadJournal } from './types.js';

/** A journal that keeps what it is told, in order. */
function journalTold(): LoadJournal & { told: unknown[] } {
  const told: unknown[] = [];
  return {
    told,
    sending: (objectApiName, rows) => told.push(['sending', objectApiName, rows]),
    created: (objectApiName, records) => told.push(['created', objectApiName, records]),
    writtenAs: () => undefined,
    flush: async () => undefined,
    close: async () => undefined,
  };
}

const ROWS = [{ referenceId: 'Contact-000001' }, { referenceId: 'Contact-000002' }];

describe('journalCallsOf', () => {
  it('tells the journal of a call before it goes, then of what it created by the key of each row', () => {
    const journal = journalTold();
    const [onAnswered, onSending] = journalCallsOf(journal, 'Contact', ROWS);

    onSending(2);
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

  it('does nothing without a journal', () => {
    const [onAnswered, onSending] = journalCallsOf(undefined, 'Contact', ROWS);

    expect(() => {
      onSending(2);
      onAnswered(0, []);
    }).not.toThrow();
  });
});
