import { describe, expect, it, vi } from 'vitest';

import {
  HeldBySnapshot,
  MAX_NOT_IN_SNAPSHOT_NAMED,
  keepNotInSnapshot,
  snapshotSentence,
  withNotInSnapshot,
} from './heldBySnapshot.js';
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

/** A snapshot holding these contacts, two to a batch, their Ids of fifteen characters. */
function snapshotOf(
  ns: number[],
  resumed = false,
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
    keep: (left) => void kept.push(left),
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
    const tally = tallyOf();
    await held.of(tally);

    expect(held.only(tally, rowsOf(1, 2))).toEqual(rowsOf(1, 2));
    expect(held.only(tally, rowsOf(3, 4, 5))).toEqual(rowsOf(3));

    expect(tally).toMatchObject({
      notInSnapshot: 2,
      notInSnapshotIds: [`${idOf(4)}AAA`, `${idOf(5)}AAA`],
    });
    expect(kept).toEqual([
      { objectApiName: 'Contact', records: 2, ids: [`${idOf(4)}AAA`, `${idOf(5)}AAA`] },
    ]);
  });

  it('holds nothing of an object its files hold nothing of', async () => {
    const { held } = snapshotOf([1]);
    const tally = tallyOf('Lead');
    await held.of(tally);

    expect(held.only(tally, rowsOf(1))).toEqual([]);
    expect(tally.notInSnapshot).toBe(1);
  });

  it('counts the records it holds that a run read to its end did not find, never for a resume', async () => {
    const run = snapshotOf([1, 2, 3]).held;
    const tally = tallyOf();
    await run.of(tally);
    run.only(tally, rowsOf(1, 3));
    run.toItsEnd(tally);
    expect(tally.leftSince).toBe(1);

    const resume = snapshotOf([1, 2, 3], true).held;
    const resumed = tallyOf();
    await resume.of(resumed);
    resume.only(resumed, rowsOf(3));
    resume.toItsEnd(resumed);
    expect(resumed.leftSince).toBeUndefined();
    expect(resumed.countedSince).toBe(true);
  });

  it('names no more than its bound, and counts them all', async () => {
    const { held } = snapshotOf([]);
    const tally = tallyOf();
    await held.of(tally);
    const ns = Array.from({ length: MAX_NOT_IN_SNAPSHOT_NAMED + 5 }, (_, i) => i + 1);

    held.only(tally, rowsOf(...ns));

    expect(tally.notInSnapshot).toBe(ns.length);
    expect(tally.notInSnapshotIds).toHaveLength(MAX_NOT_IN_SNAPSHOT_NAMED);
  });
});

describe('what a snapshot keeps of the records it holds no copy of', () => {
  it('counts once a record a run left and its resume read again', () => {
    const first = withNotInSnapshot(MASKING, {
      objectApiName: 'Contact',
      records: 2,
      ids: [idOf(1), idOf(2)],
    });
    const second = withNotInSnapshot(first, {
      objectApiName: 'Contact',
      records: 2,
      ids: [`${idOf(2)}AAA`, `${idOf(3)}AAA`],
    });
    const other = withNotInSnapshot(second, {
      objectApiName: 'Lead',
      records: 1,
      ids: [idOf(9)],
    });

    expect(other.notInSnapshot).toEqual([
      { objectApiName: 'Contact', records: 3, ids: [idOf(1), idOf(2), `${idOf(3)}AAA`] },
      { objectApiName: 'Lead', records: 1, ids: [idOf(9)] },
    ]);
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
