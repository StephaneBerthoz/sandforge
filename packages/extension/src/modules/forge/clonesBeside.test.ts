import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clonesBeside, openWritesOfClone } from './clonesBeside.js';
import type { OpenInsertCall } from './ForgeInFlight.js';
import { noteRunsAs, noteStorageBegun, noteStorageWritten } from './storageWritten.js';

const ORG = '00D000000000001AAA';
const AT = '2026-09-20T10:02:05.000Z';
const from = Date.parse(AT);
const MINUTE = 60_000;
const WROTE = { from: from - MINUTE, to: from };

/** Journals that each hold `open` calls. */
const journals = (
  open: OpenInsertCall[] | Error = [{ objectApiName: 'Lead', rows: 2, at: AT }],
) => ({
  pathOf: (id: string) => `/runs/${id}.ndjson`,
  openCallsAt: vi.fn((_file: string) => {
    if (open instanceof Error) throw open;
    return open;
  }),
});
const LEFT_OPEN = {
  action: 'forge_execute',
  unanswered: [{ objectApiName: 'Lead', from, to: from + 10 * MINUTE }],
};

describe('openWritesOfClone', () => {
  it('names the calls and the jobs a journal has no answer of, nothing when it has none, and says when it cannot be read that it may have some', () => {
    expect(openWritesOfClone(journals(), '/runs/j.ndjson')).toEqual(LEFT_OPEN);
    const job = [{ objectApiName: 'Lead', rows: 2, at: AT, job: '750000000000001AAA' }];
    expect(openWritesOfClone(journals(job), '/runs/j.ndjson').unanswered).toEqual([
      { objectApiName: 'Lead', from, to: from + 24 * 60 * MINUTE },
    ]);
    expect(openWritesOfClone(journals([]), '/runs/j.ndjson')).toEqual({});
    // Its records are named, and what one of its calls may have written is not.
    expect(openWritesOfClone(journals(new Error('EACCES')), '/runs/j.ndjson')).toEqual({
      action: 'forge_execute',
      idsUntold: true,
      lastCallUntold: true,
    });
  });
});

describe('clonesBeside', () => {
  const clone = (
    forgeId: string,
    journalId: string,
    status: 'success' | 'partial' = 'partial',
  ) => ({
    forgeId,
    journalId,
    status,
  });

  it('adds to when a clone wrote the calls it left open, reading the journal of no other', () => {
    const kept = journals();
    const { spanOf } = clonesBeside([], undefined, kept, () => true);

    expect(spanOf(clone('f-1', 'j-1'), WROTE)).toEqual({ ...WROTE, ...LEFT_OPEN });
    // The plan kept of a clone the history dropped names its journal another way.
    const plan = { forgeId: 'f-2', status: 'partial', inJournal: { journalId: 'j-2' } } as never;
    expect(spanOf(plan, WROTE)).toEqual({ ...WROTE, ...LEFT_OPEN });
    expect(kept.openCallsAt.mock.calls).toEqual([['/runs/j-1.ndjson'], ['/runs/j-2.ndjson']]);

    // One that ended with every call answered, or with no journal.
    expect(spanOf(clone('f-3', 'j-3', 'success'), WROTE)).toEqual(WROTE);
    expect(spanOf({ forgeId: 'f-4', status: 'partial' }, WROTE)).toEqual(WROTE);
    expect(
      clonesBeside([], undefined, undefined, () => true).spanOf(clone('f', 'j'), WROTE),
    ).toEqual(WROTE);
    expect(kept.openCallsAt).toHaveBeenCalledTimes(2);
  });

  it('reads no journal of a clone out of reach, its last call counted, nor of a part of the run told', () => {
    const kept = journals();
    const asked: number[] = [];
    const far = clonesBeside([], undefined, kept, ({ to }) => {
      asked.push(to);
      return false;
    });

    expect(far.spanOf(clone('f-1', 'j-1'), WROTE)).toEqual(WROTE);
    expect(asked).toEqual([WROTE.to + 10 * MINUTE]);
    // Two parts of one clone share a journal: the calls of the one told are its own.
    const parts = [clone('f-1', 'j-1'), clone('f-2', 'j-1')];
    const told = clonesBeside(parts, 'f-2', kept, () => true);
    expect(told.spanOf(parts[0], WROTE)).toEqual(WROTE);
    expect(kept.openCallsAt).not.toHaveBeenCalled();
  });

  describe('of the clones noted as they began', () => {
    let dir: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'sandforge-clones-beside-'));
    });
    afterEach(() => {
      noteRunsAs('terminal');
      rmSync(dir, { recursive: true, force: true });
    });
    const began = (journalId: string, action = 'forge_execute'): void =>
      noteStorageBegun(ORG, `op-${journalId}`, 0, {
        dir,
        action,
        keptAs: journalId,
        now: new Date(from),
      });
    const told = (alive: boolean, of?: string) =>
      clonesBeside([clone('f-1', 'j-listed')], of, undefined, () => true)
        .notListed(ORG, { dir, now: new Date(from + 5 * MINUTE), alive: () => alive })
        .map(({ unended, ...run }) => ({ ...run, began: unended?.begunAt }));

    it('names those of this side with no end that no history holds, by when they wrote', () => {
      noteRunsAs('extension');
      began('j-1');
      began('j-listed');
      began('j-2');
      noteStorageWritten(ORG, {}, { dir, run: 'op-j-2', now: new Date(from + MINUTE) });
      began('j-3', 'backup_restore');
      noteRunsAs('terminal');
      began('j-4');
      noteRunsAs('extension');

      const one = { ids: [], idsUntold: true, action: 'forge_execute', from, began: AT };
      // Taken up again in another window, one the history holds writes on.
      expect(told(true)).toEqual([
        { ...one, to: from + 5 * MINUTE },
        { ...one, to: from + 5 * MINUTE },
      ]);
      // Never the clone it is told to.
      expect(told(true, 'f-1')).toHaveLength(1);
      // Its window gone, the one the history holds is told by the history.
      expect(told(false)).toEqual([{ ...one, to: expect.any(Number) }]);
    });

    it('names none of no org', () => {
      expect(clonesBeside([], undefined, undefined, () => true).notListed(undefined)).toEqual([]);
    });
  });
});
