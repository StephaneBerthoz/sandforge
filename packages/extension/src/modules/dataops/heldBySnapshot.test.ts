import { describe, expect, it, vi } from 'vitest';

import {
  HeldBySnapshot,
  keepNotInSnapshot,
  snapshotSentence,
  withNotInSnapshot,
  type MaskedWork,
} from './heldBySnapshot.js';
import type { LeftBeforeReads } from './leftBefore.js';
import { MAX_NOT_IN_SNAPSHOT_NAMED } from './MaskingCheckpointStore.js';
import type { MaskingTally } from './maskingTally.js';
import type { MaskingOfSnapshot, NotInSnapshot } from './maskingVerification.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}`;
const rowsOf = (...ns: number[]): Array<Record<string, unknown>> =>
  ns.map((n) => ({ Id: `${idOf(n)}AAA` }));

function tallyOf(objectApiName = 'Contact'): MaskingTally {
  return {
    objectApiName,
    total: 0,
    masked: 0,
    nothingToMask: 0,
    refused: 0,
    unanswered: 0,
    done: false,
  };
}

/** An object of a run, as the run holds it, where it stands before it is read. */
function workOf(
  objectApiName = 'Contact',
  progress: Partial<MaskedWork['progress']> = {},
): MaskedWork {
  return {
    tally: tallyOf(objectApiName),
    progress: { objectApiName, done: false, refused: [], ...progress },
  };
}

/** A snapshot holding these contacts, two to a batch, their Ids of fifteen characters. */
function snapshotOf(
  ns: number[],
  resumed = false,
  left: NotInSnapshot[] = [],
): { held: HeldBySnapshot; kept: NotInSnapshot[] } {
  const kept: NotInSnapshot[] = [];
  const held = new HeldBySnapshot('run-snapshot', {
    resumed,
    batches: async (objectApiName) => ({
      async *[Symbol.asyncIterator]() {
        if (objectApiName !== 'Contact') return;
        for (let i = 0; i < ns.length; i += 2) {
          yield ns.slice(i, i + 2).map((n) => ({ Id: idOf(n) }));
        }
      },
    }),
    left: () => left,
    keep: (now) => void kept.push(now),
  });
  return { held, kept };
}

const MASKING: MaskingOfSnapshot = {
  runId: 'run',
  templateId: 'tpl',
  templateName: 'Tpl',
  rules: [],
};

describe('HeldBySnapshot', () => {
  it('gives back the rows it holds, whatever the form of their Ids, and counts and names the others', async () => {
    const { held, kept } = snapshotOf([3, 1, 2]);
    const work = workOf();
    await held.of(work.tally);

    expect(held.only(work, rowsOf(1, 2))).toEqual(rowsOf(1, 2));
    expect(held.only(work, rowsOf(3, 4, 5))).toEqual(rowsOf(3));
    expect(held.only(work, rowsOf(6))).toEqual([]);

    const ids = [4, 5, 6].map((n) => `${idOf(n)}AAA`);
    expect(work.tally).toMatchObject({ notInSnapshot: 3, notInSnapshotIds: ids });
    // Kept beside where the run got, and with the snapshot, all of them each time.
    expect(work.progress.notInSnapshot).toEqual({ records: 3, ids });
    expect(kept).toEqual([
      { objectApiName: 'Contact', records: 2, ids: ids.slice(0, 2) },
      { objectApiName: 'Contact', records: 3, ids },
    ]);
  });

  it('holds nothing of an object its files hold nothing of', async () => {
    const { held } = snapshotOf([1]);
    const work = workOf('Lead');
    await held.of(work.tally);

    expect(held.only(work, rowsOf(1))).toEqual([]);
    expect(work.tally.notInSnapshot).toBe(1);
  });

  it('counts the records it holds that a run read to its end did not find, never for a resume', async () => {
    const run = snapshotOf([1, 2, 3]).held;
    const work = workOf();
    await run.of(work.tally);
    run.only(work, rowsOf(1, 3));
    run.toItsEnd(work.tally);
    expect(work.tally.leftSince).toBe(1);

    const resume = snapshotOf([1, 2, 3], true).held;
    const resumed = workOf();
    await resume.of(resumed.tally);
    resume.only(resumed, rowsOf(3, 4));
    resume.toItsEnd(resumed.tally);
    expect(resumed.tally.leftSince).toBeUndefined();
    expect(resumed.tally.notInSnapshotRead).toBe(1);
  });

  it('names no more than its bound, and counts them all', async () => {
    const { held } = snapshotOf([]);
    const work = workOf();
    await held.of(work.tally);
    const ns = Array.from({ length: MAX_NOT_IN_SNAPSHOT_NAMED + 5 }, (_, i) => i + 1);

    held.only(work, rowsOf(...ns));

    expect(work.tally.notInSnapshot).toBe(ns.length);
    expect(work.tally.notInSnapshotIds).toHaveLength(MAX_NOT_IN_SNAPSHOT_NAMED);
    expect(work.progress.notInSnapshot?.ids).toHaveLength(MAX_NOT_IN_SNAPSHOT_NAMED);
  });

  describe('of a resume', () => {
    const reads: LeftBeforeReads = {
      fields: async () => ({ select: 'Id', rulesOf: () => [] }),
      rows: async () => [],
      stopped: () => false,
      log: () => undefined,
    };

    it('counts and names what the runs before it left, as they stopped or as the snapshot says, each once', async () => {
      const { held, kept } = snapshotOf([1, 2], true, [
        { objectApiName: 'Contact', records: 2, ids: [idOf(4), idOf(6)] },
        { objectApiName: 'Lead', records: 1, ids: [idOf(9)] },
      ]);
      const contact = workOf('Contact', {
        afterId: idOf(5),
        notInSnapshot: { records: 2, ids: [`${idOf(3)}AAA`, `${idOf(4)}AAA`] },
      });
      const lead = workOf('Lead', { done: true });
      const other = workOf('Case');

      held.carryOn([contact, lead, other]);

      // The sixth lies past where the run stopped: it is met again, and counted then.
      expect(contact.tally).toMatchObject({
        notInSnapshot: 2,
        notInSnapshotIds: [`${idOf(3)}AAA`, `${idOf(4)}AAA`],
      });
      expect(contact.progress.notInSnapshot?.records).toBe(3);
      expect(lead.tally).toMatchObject({ notInSnapshot: 1, notInSnapshotIds: [idOf(9)] });
      expect(other.tally.notInSnapshot).toBeUndefined();

      await held.of(contact.tally);
      held.only(contact, rowsOf(6));
      expect(contact.tally.notInSnapshot).toBe(3);
      expect(contact.progress.notInSnapshot?.records).toBe(3);
      expect(kept.at(-1)).toMatchObject({ objectApiName: 'Contact', records: 3 });
    });

    it('counts no more, and takes off the snapshot, those that hold nothing to mask any more', async () => {
      const { held, kept } = snapshotOf([1], true, [
        { objectApiName: 'Contact', records: 1, ids: [idOf(4)] },
      ]);
      const work = workOf('Contact', { done: true });
      work.tally.done = true;
      held.carryOn([work]);

      await held.settle([work], () => reads);

      expect(work.tally).toMatchObject({
        notInSnapshot: 0,
        notInSnapshotIds: [],
        settledSince: 1,
      });
      expect(work.progress.notInSnapshot).toBeUndefined();
      expect(kept).toEqual([{ objectApiName: 'Contact', records: 0, ids: [] }]);
      expect(snapshotSentence([work.tally], 's')).toContain(
        '1 record(s) an earlier run left (Contact 1) are counted no more',
      );
    });

    it('takes off the snapshot one past where the run stopped that it did not meet: it has left the org since', async () => {
      const { held, kept } = snapshotOf([1], true, [
        { objectApiName: 'Contact', records: 1, ids: [idOf(6)] },
      ]);
      const work = workOf('Contact', { afterId: idOf(5) });
      held.carryOn([work]);
      expect(work.tally.notInSnapshot).toBeUndefined();
      work.tally.done = true;

      await held.settle([work], () => reads);

      expect(kept).toEqual([{ objectApiName: 'Contact', records: 0, ids: [] }]);
    });

    it('leaves them as they are of a first run, which carries nothing on', () => {
      const { held } = snapshotOf([1], false, [
        { objectApiName: 'Contact', records: 1, ids: [idOf(4)] },
      ]);
      const work = workOf('Contact', { done: true });
      held.carryOn([work]);
      expect(work.tally.notInSnapshot).toBeUndefined();
    });
  });
});

describe('what a snapshot keeps of the records it holds no copy of', () => {
  it('puts those of an object in place of the ones it kept of it, and none of an object none is left of', () => {
    const contact = (...ns: number[]): NotInSnapshot => ({
      objectApiName: 'Contact',
      records: ns.length,
      ids: ns.map(idOf),
    });
    const lead = { objectApiName: 'Lead', records: 1, ids: [idOf(9)] };
    const kept = [contact(1), lead, contact(1, 2)].reduce(withNotInSnapshot, MASKING);

    expect(kept.notInSnapshot).toEqual([lead, contact(1, 2)]);
    const none = [contact(), { ...lead, records: 0, ids: [] }].reduce(withNotInSnapshot, kept);
    expect(none).toEqual(MASKING);
  });

  it('keeps them in its metadata, the rest as it was, and says in the log what it could not keep', () => {
    const left = { objectApiName: 'Contact', records: 1, ids: [idOf(1)] };
    const kept = new Map<string, unknown>([['backup:s', { orgId: 'org', masking: MASKING }]]);
    const store = {
      get: (key: string) => kept.get(key),
      set: (key: string, value: unknown) => void kept.set(key, value),
    } as never;
    const log = vi.fn();

    keepNotInSnapshot(store, 's', left, log);
    keepNotInSnapshot(store, 'gone', left, log);

    expect(kept.get('backup:s')).toEqual({
      orgId: 'org',
      masking: { ...MASKING, notInSnapshot: [left] },
    });
    expect(kept.has('backup:gone')).toBe(false);
    expect(log).not.toHaveBeenCalled();

    const refusing = {
      get: (key: string) => kept.get(key),
      set: () => {
        throw new Error('disk full');
      },
    } as never;
    keepNotInSnapshot(refusing, 's', left, log);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 Contact record(s) snapshot s'));
  });
});

describe('snapshotSentence', () => {
  it('names by object the records left for want of a copy, and those of the snapshot not found', () => {
    const said = snapshotSentence(
      [
        { ...tallyOf(), notInSnapshot: 2 },
        { ...tallyOf('Lead'), leftSince: 1 },
      ],
      'run-snapshot',
    );

    expect(said).toContain('2 record(s) keep their values (Contact 2): snapshot run-snapshot');
    expect(said).toContain('Run it again');
    expect(said).toContain('1 record(s) of its snapshot (Lead 1)');
  });

  it('is empty when the snapshot held every row read, and every row it held was read', () => {
    expect(snapshotSentence([tallyOf()], 'run-snapshot')).toBe('');
  });
});
