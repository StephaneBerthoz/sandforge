import { describe, expect, it, vi } from 'vitest';

import { changedAsItWrote, listenedTo } from '../../core/engine/changedAsItWrote.js';
import {
  changedAsMaskedListed,
  keepsChangesWith,
  LeftAsChanged,
  putBackFrom,
  type MaskingKept,
} from './changedAsMasked.js';
import type { BackupSet } from './slices/backupSet.js';

/*
 * What someone changes as a masking writes is kept with the values the
 * masking kept first, as it is told, and a restore of those leaves it.
 */

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

/** A machine's store, and a masking that keeps its values in it. */
function maskingOf(
  over: Partial<MaskingKept> = {},
  held: Record<string, unknown> = { 'backup:run-1-snapshot': { orgId: 'org-1' } },
) {
  const kept = new Map(Object.entries(held));
  const log = vi.fn();
  const masking: MaskingKept = {
    set: () => undefined,
    snapshotId: () => 'run-1-snapshot',
    sets: { save: vi.fn() },
    store: {
      get: <T>(key: string) => kept.get(key) as T | undefined,
      set: (key: string, value: unknown) => void kept.set(key, value),
    } as MaskingKept['store'],
    log,
    ...over,
  };
  return { masking, kept, log };
}

describe('keepsChangesWith', () => {
  it('adds each record told to what the snapshot keeps, once, beside those of the run it carries on', () => {
    const { masking, kept } = maskingOf(undefined, {
      'backup:run-1-snapshot': { orgId: 'org-1', changedAsItWrote: [idOf(1)] },
    });
    listenedTo(() => {
      const theirs = keepsChangesWith(masking);
      changedAsItWrote('Contact', [idOf(2), idOf(1).slice(0, 15)]);
      changedAsItWrote('Contact', [idOf(2)]);
      theirs.stop();
      changedAsItWrote('Contact', [idOf(3)]);
    });

    expect(kept.get('backup:run-1-snapshot')).toEqual({
      orgId: 'org-1',
      changedAsItWrote: [idOf(1), idOf(2)],
    });
  });

  it('keeps them in the manifest of a set, and not with a snapshot', () => {
    const set = { setId: 'run-1' } as BackupSet;
    const { masking, kept } = maskingOf({ set: () => set });
    listenedTo(() => {
      keepsChangesWith(masking);
      changedAsItWrote('Contact', [idOf(2)]);
    });

    expect(set.changedAsItWrote).toEqual([idOf(2)]);
    expect(masking.sets.save).toHaveBeenCalledWith(set);
    expect(kept.get('backup:run-1-snapshot')).toEqual({ orgId: 'org-1' });
  });

  it('keeps nothing of a masking that kept no value, nor with a snapshot deleted since', () => {
    const none = maskingOf({ snapshotId: () => undefined });
    const gone = maskingOf(undefined, {});
    listenedTo(() => {
      keepsChangesWith(none.masking);
      keepsChangesWith(gone.masking);
      changedAsItWrote('Contact', [idOf(2)]);
    });

    expect(none.kept.get('backup:run-1-snapshot')).toEqual({ orgId: 'org-1' });
    expect(gone.kept.size).toBe(0);
  });

  it('no longer keeps one the masking has masked since, and keeps it again when they change it again', () => {
    const { masking, kept } = maskingOf();
    const now = (): unknown =>
      (kept.get('backup:run-1-snapshot') as { changedAsItWrote?: string[] }).changedAsItWrote;
    listenedTo(() => {
      const theirs = keepsChangesWith(masking);
      theirs.aboutToMask()([idOf(2)]);
      expect(now()).toBeUndefined();
      changedAsItWrote('Contact', [idOf(1), idOf(2)]);
      theirs.aboutToMask()([idOf(2), idOf(3)]);
      expect(now()).toEqual([idOf(1)]);
      changedAsItWrote('Contact', [idOf(2)]);
      expect(now()).toEqual([idOf(1), idOf(2)]);
    });
  });

  it('keeps one changed during the very call that masks it, until a later one does', () => {
    const { masking, kept } = maskingOf();
    const now = (): unknown =>
      (kept.get('backup:run-1-snapshot') as { changedAsItWrote?: string[] }).changedAsItWrote;
    listenedTo(() => {
      const theirs = keepsChangesWith(masking);
      const masked = theirs.aboutToMask();
      changedAsItWrote('Contact', [idOf(2)]);
      masked([idOf(1), idOf(2)]);
      expect(now()).toEqual([idOf(2)]);
      theirs.aboutToMask()([idOf(2)]);
      expect(now()).toEqual([]);
    });
  });

  it('says a record masked since that it could not take off, which a restore still leaves', () => {
    const { masking, log } = maskingOf(undefined, {
      'backup:run-1-snapshot': { changedAsItWrote: [idOf(2)] },
    });
    masking.store.set = () => {
      throw new Error('disk full');
    };
    listenedTo(() => keepsChangesWith(masking).aboutToMask()([idOf(2)]));

    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/a restore still leaves 1 record\(s\).*disk full/),
    );
  });

  it('says which records it could not keep, and what a restore would do to them', () => {
    const { masking, log } = maskingOf();
    masking.store.set = () => {
      throw new Error('disk full');
    };
    listenedTo(() => {
      keepsChangesWith(masking);
      changedAsItWrote('Contact', [idOf(2)]);
    });

    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(
        new RegExp(
          `${idOf(2)}.*snapshot run-1-snapshot, whose restore would write over.*disk full`,
        ),
      ),
    );
  });
});

describe('putBackFrom', () => {
  const theirs = { changedAsItWrote: [idOf(1), idOf(2), idOf(3)] };
  const rows = [idOf(1), idOf(2), idOf(7)].map((Id) => ({ Id }));

  it('no longer keeps those a restore has put back, and keeps those it could not', () => {
    const { masking, kept } = maskingOf(undefined, { 'backup:run-1-snapshot': theirs });
    putBackFrom(masking)(rows, [idOf(2).slice(0, 15)]);
    expect(kept.get('backup:run-1-snapshot')).toEqual({ changedAsItWrote: [idOf(2), idOf(3)] });

    const set = { setId: 'run-1', ...theirs } as BackupSet;
    const sliced = maskingOf({ set: () => set });
    putBackFrom(sliced.masking)(rows);
    expect(set.changedAsItWrote).toEqual([idOf(3)]);
    expect(sliced.masking.sets.save).toHaveBeenCalledTimes(1);
  });

  it('writes nothing where none of the rows is one of theirs, and says what it could not take off', () => {
    const { masking, kept, log } = maskingOf(undefined, { 'backup:run-1-snapshot': theirs });
    masking.store.set = () => {
      throw new Error('disk full');
    };
    putBackFrom(masking)([{ Id: idOf(8) }]);
    expect(log).not.toHaveBeenCalled();
    putBackFrom(masking)(rows);
    expect(log).toHaveBeenCalledWith(
      expect.stringMatching(/2 record\(s\).*the next restore still leaves them.*disk full/),
    );
    expect(kept.get('backup:run-1-snapshot')).toEqual(theirs);
  });
});

describe('LeftAsChanged', () => {
  const kept = { changedAsItWrote: [idOf(2), idOf(3), idOf(9)] };

  it('leaves those it meets in what it puts back, whichever length their ids have', async () => {
    const theirs = LeftAsChanged.of(kept, false);
    const left = await theirs?.among([idOf(1), idOf(2).slice(0, 15), idOf(3)]);

    expect([...(left ?? [])]).toEqual([idOf(2).slice(0, 15), idOf(3).slice(0, 15)]);
    expect(theirs?.answer).toEqual({
      whileMasking: true,
      recordIds: [idOf(2).slice(0, 15), idOf(3)],
    });
    expect(theirs?.sentence(false)).toBe(
      `; 2 that someone changed while the masking was writing were left as they are ` +
        `(${idOf(2).slice(0, 15)}, ${idOf(3)}) unless the restore includes the records changed since`,
    );
    expect(theirs?.sentence(true)).toMatch(/changed since \(--include-changed\)$/);
  });

  it('says nothing of a restore that met none, and is none when asked to include them', () => {
    expect(LeftAsChanged.of(kept, false)?.sentence(false)).toBe('');
    expect(LeftAsChanged.of(kept, true)).toBeUndefined();
    expect(LeftAsChanged.of({}, false)).toBeUndefined();
  });

  it('names the first ten in its message, and counts the others', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => idOf(i + 1));
    const theirs = LeftAsChanged.of({ changedAsItWrote: ids }, false);
    await theirs?.among(ids);

    expect(theirs?.sentence(false)).toContain(`${idOf(10)} and 2 more)`);
    expect(theirs?.answer.recordIds).toHaveLength(12);
  });
});

describe('changedAsMaskedListed', () => {
  it('counts them, and says nothing when there is none', () => {
    expect(changedAsMaskedListed({ changedAsItWrote: [idOf(1), idOf(1)] })).toEqual({
      changedAsItWrote: 1,
    });
    expect(changedAsMaskedListed({})).toEqual({});
  });
});
