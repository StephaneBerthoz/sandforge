import { describe, expect, it, vi } from 'vitest';

import {
  HeldBySnapshot,
  leftNotKeptSentence,
  leftSaidWith,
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

/** What the runs said of a snapshot as they went, in order. */
type Said = Array<
  { open: true } | { keep: NotInSnapshot } | { close: readonly NotInSnapshot[]; whole: boolean }
>;

/** A snapshot holding these contacts, two to a batch, their Ids of fifteen characters. */
function snapshotOf(
  ns: number[],
  resumed = false,
  left: NotInSnapshot[] = [],
  unkept?: string,
  count?: number,
): { held: HeldBySnapshot; said: Said } {
  const said: Said = [];
  const held = new HeldBySnapshot('run-snapshot', {
    resumed,
    rows: {
      kept: (objectApiName) => (objectApiName === 'Contact' ? (count ?? ns.length) : undefined),
      batches: async (objectApiName) => ({
        async *[Symbol.asyncIterator]() {
          if (objectApiName !== 'Contact') return;
          for (let i = 0; i < ns.length; i += 2) {
            yield ns.slice(i, i + 2).map((n) => ({ Id: idOf(n) }));
          }
        },
      }),
    },
    said: {
      left: () => left,
      open: () => void said.push({ open: true }),
      keep: (now) => void said.push({ keep: now }),
      close: (now, whole) => {
        said.push({ close: now, whole });
        return unkept;
      },
    },
  });
  return { held, said };
}

/** What re-reads a record left before: `rows` alone are there still. */
const readsOf = (rows: Array<Record<string, unknown>> = []): LeftBeforeReads => ({
  fields: async () => ({ select: 'Id', rulesOf: () => [] }),
  rows: async () => rows,
  stopped: () => false,
  log: () => undefined,
});

const MASKING: MaskingOfSnapshot = {
  runId: 'run',
  templateId: 'tpl',
  templateName: 'Tpl',
  rules: [],
};

describe('HeldBySnapshot', () => {
  it('gives back the rows it holds, whatever the form of their Ids, and counts and names the others', async () => {
    const { held, said } = snapshotOf([3, 1, 2]);
    const work = workOf();
    await held.of(work.tally);

    expect(held.only(work, rowsOf(1, 2))).toEqual(rowsOf(1, 2));
    expect(held.only(work, rowsOf(3, 4, 5))).toEqual(rowsOf(3));
    expect(held.only(work, rowsOf(6))).toEqual([]);

    const ids = [4, 5, 6].map((n) => `${idOf(n)}AAA`);
    expect(work.tally).toMatchObject({ notInSnapshot: 3, notInSnapshotIds: ids });
    // Kept beside where the run got, and with the snapshot, all of them each time.
    expect(work.progress.notInSnapshot).toEqual({ records: 3, ids });
    expect(said).toEqual([
      { keep: { objectApiName: 'Contact', records: 2, ids: ids.slice(0, 2) } },
      { keep: { objectApiName: 'Contact', records: 3, ids } },
    ]);
  });

  it('leaves out of those it holds no copy of the ones with nothing to mask, which a resume had counted', async () => {
    const toMask = (row: Record<string, unknown>): boolean => row.Id !== `${idOf(3)}AAA`;
    for (const resumed of [false, true]) {
      const { held, said } = snapshotOf([1], resumed);
      const work = workOf();
      await held.of(work.tally);

      expect(held.only(work, rowsOf(1, 2, 3), toMask)).toEqual(rowsOf(1));

      expect(work.tally).toMatchObject({
        notInSnapshot: 1,
        notInSnapshotIds: [`${idOf(2)}AAA`],
        nothingToMask: resumed ? 1 : 0,
      });
      expect(said).toHaveLength(1);
    }
  });

  it('says all it left with the snapshot as the run ends, and all is said only of a run that read every object to its end', async () => {
    const ends = async (done: boolean, stopped: boolean): Promise<unknown> => {
      const { held, said } = snapshotOf([1]);
      const contact = workOf();
      const lead = workOf('Lead');
      await held.of(contact.tally);
      held.only(contact, rowsOf(1, 2));
      contact.tally.done = true;
      lead.tally.done = done;
      expect(await held.end([contact, lead], stopped, () => readsOf())).toBeUndefined();
      return said.at(-1);
    };
    const close = [{ objectApiName: 'Contact', records: 1, ids: [`${idOf(2)}AAA`] }];

    expect(await ends(true, false)).toEqual({ close, whole: true });
    expect(await ends(false, false)).toEqual({ close, whole: false });
    // A stop that came once every object was read left nothing unsaid.
    expect(await ends(true, true)).toEqual({ close, whole: true });
  });

  it('gives back why the store did not keep what the run left', async () => {
    const { held } = snapshotOf([1], false, [], 'disk full');
    const work = workOf();
    work.tally.done = true;

    expect(await held.end([work], false, () => readsOf())).toBe('disk full');
  });

  it('holds nothing of an object its files hold nothing of', async () => {
    const { held } = snapshotOf([1]);
    const work = workOf('Lead');
    await held.of(work.tally);

    expect(held.only(work, rowsOf(1))).toEqual([]);
    expect(work.tally.notInSnapshot).toBe(1);
  });

  it('stops the run before it reads an object the snapshot no longer gives back whole', async () => {
    const { held } = snapshotOf([1, 2], false, [], undefined, 3);

    await expect(held.of(tallyOf())).rejects.toMatchObject({
      code: 'SNAPSHOT_DAMAGED',
      message: expect.stringContaining('holds 2 of the 3 Contact record(s)') as string,
    });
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

  describe('of what was created while the run went', () => {
    it('tells apart those it holds no copy of and that are not named, and counts them with the others', async () => {
      const { held, said } = snapshotOf([1, 2]);
      const work = workOf();
      await held.of(work.tally);
      held.only(work, rowsOf(1, 2, 3));

      const isNew = held.notYetLeft(work);
      expect([1, 3, 4].map((n) => isNew(`${idOf(n)}AAA`))).toEqual([false, false, true]);
      held.leftMeanwhile(work, { records: 1, ids: [`${idOf(4)}AAA`] });

      const left = { records: 2, ids: [`${idOf(3)}AAA`, `${idOf(4)}AAA`] };
      expect(work.tally).toMatchObject({ notInSnapshot: 2, notInSnapshotIds: left.ids });
      expect(work.progress.notInSnapshot).toEqual(left);
      expect(said.at(-1)).toEqual({ keep: { objectApiName: 'Contact', ...left } });
    });

    it('tells by Id those it had counted past the ones it names, and adds each other', async () => {
      const { held } = snapshotOf([]);
      const work = workOf();
      await held.of(work.tally);
      const read = Array.from({ length: MAX_NOT_IN_SNAPSHOT_NAMED + 5 }, (_, i) => i + 1);
      held.only(work, rowsOf(...read));

      // The five it does not name may be found again or not: their creation date decides.
      const isNew = held.notYetLeft(work);
      const came = [...read, read.length + 1].map((n) => `${idOf(n)}AAA`).filter(isNew);
      expect(came).toEqual([`${idOf(read.length + 1)}AAA`]);
      held.leftMeanwhile(work, { records: 1, ids: came });
      expect(work.tally.notInSnapshot).toBe(read.length + 1);

      held.leftMeanwhile(work, { records: 1, ids: came });
      expect(work.tally.notInSnapshot).toBe(read.length + 1);
    });

    it('counts none twice of those the run it resumes had counted past the ones it names', async () => {
      const { held } = snapshotOf([], true);
      const ids = Array.from({ length: MAX_NOT_IN_SNAPSHOT_NAMED }, (_, i) => `${idOf(i + 1)}AAA`);
      const work = workOf('Contact', {
        afterId: `${idOf(9_999)}AAA`,
        notInSnapshot: { records: ids.length + 5, ids },
      });
      held.carryOn([work]);
      await held.of(work.tally);

      // The five no Id is kept of, and one more.
      held.leftMeanwhile(work, { records: 6, ids: [`${idOf(9_000)}AAA`] });

      expect(work.tally.notInSnapshot).toBe(ids.length + 6);
    });

    it('counts no more, once settled, one a run before it left that its own user had created', async () => {
      const { held } = snapshotOf([1], true);
      const ids = [4, 5, 6].map((n) => `${idOf(n)}AAA`);
      const work = workOf('Contact', {
        afterId: `${idOf(9)}AAA`,
        notInSnapshot: { records: 3, ids },
      });
      work.tally.done = true;
      held.carryOn([work]);
      // Read again as the run ends, with one that came since: the user created all but the second.
      work.tally.createdByRunUser = 3;
      held.createdByRunUser(work, [ids[0], ids[2], `${idOf(7)}AAA`]);

      // The first two hold nothing to mask any more; the third holds what it held.
      await held.end([work], false, () => ({
        ...readsOf([{ Id: ids[2], Email: 'real@corp-sample.test' }]),
        fields: async () => ({
          select: 'Id, Email',
          rulesOf: () => [
            { objectApiName: 'Contact', fieldApiName: 'Email', method: 'redact', config: {} },
          ],
        }),
      }));

      expect(work.tally).toMatchObject({
        settledSince: 2,
        notInSnapshot: 1,
        notInSnapshotIds: [ids[2]],
        createdByRunUser: 2,
      });
    });

    it('leaves the snapshot saying that all is not said when it could not be looked for', async () => {
      const { held, said } = snapshotOf([1]);
      const work = workOf();
      work.tally.done = true;

      await held.end([work], false, () => readsOf(), false);

      expect(said.at(-1)).toEqual({ close: [], whole: false });
    });
  });

  describe('of a resume', () => {
    it('counts and names what the runs before it left, as they stopped or as the snapshot says, each once', async () => {
      const { held, said } = snapshotOf([1, 2], true, [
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
      expect(said).toEqual([{ open: true }]);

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
      expect(said.at(-1)).toMatchObject({ keep: { objectApiName: 'Contact', records: 3 } });
    });

    it('counts no more, and takes off the snapshot, those that hold nothing to mask any more', async () => {
      const { held, said } = snapshotOf([1], true, [
        { objectApiName: 'Contact', records: 1, ids: [idOf(4)] },
      ]);
      const work = workOf('Contact', { done: true });
      work.tally.done = true;
      held.carryOn([work]);

      await held.end([work], false, () => readsOf());

      expect(work.tally).toMatchObject({
        notInSnapshot: 0,
        notInSnapshotIds: [],
        settledSince: 1,
      });
      expect(work.progress.notInSnapshot).toBeUndefined();
      expect(said).toEqual([{ open: true }, { close: [], whole: true }]);
      expect(snapshotSentence([work.tally], 's')).toContain(
        '1 record(s) an earlier run left (Contact 1) are counted no more',
      );
    });

    it('takes off the snapshot one past where the run stopped that it did not meet: it has left the org since', async () => {
      const { held, said } = snapshotOf([1], true, [
        { objectApiName: 'Contact', records: 1, ids: [idOf(6)] },
      ]);
      const work = workOf('Contact', { afterId: idOf(5) });
      held.carryOn([work]);
      expect(work.tally.notInSnapshot).toBeUndefined();
      work.tally.done = true;

      await held.end([work], false, () => readsOf());

      expect(said).toEqual([{ open: true }, { close: [], whole: true }]);
    });

    it('counts them still, reading none again, when a stop came first', async () => {
      const left = [{ objectApiName: 'Contact', records: 1, ids: [idOf(4)] }];
      const { held, said } = snapshotOf([1], true, left);
      const work = workOf('Contact', { done: true });
      work.tally.done = true;
      held.carryOn([work]);
      const reads = vi.fn(() => readsOf());

      await held.end([work], true, reads);

      expect(reads).not.toHaveBeenCalled();
      expect(work.tally.notInSnapshot).toBe(1);
      expect(said.at(-1)).toEqual({ close: left, whole: true });
    });

    it('leaves them as they are of a first run, which carries nothing on', () => {
      const { held, said } = snapshotOf([1], false, [
        { objectApiName: 'Contact', records: 1, ids: [idOf(4)] },
      ]);
      const work = workOf('Contact', { done: true });
      held.carryOn([work]);
      expect(work.tally.notInSnapshot).toBeUndefined();
      expect(said).toEqual([]);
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

  describe('in its metadata', () => {
    const left = { objectApiName: 'Contact', records: 1, ids: [idOf(1)] };
    const key = 'backup:s';

    /** A store keeping this of a snapshot's masking, which refuses to write when `full`. */
    function storeOf(masking?: MaskingOfSnapshot): {
      said: ReturnType<typeof leftSaidWith>;
      masking: () => MaskingOfSnapshot | undefined;
      log: ReturnType<typeof vi.fn>;
      full: { now: boolean };
      kept: Map<string, unknown>;
    } {
      const kept = new Map<string, unknown>([[key, { orgId: 'org', ...(masking && { masking }) }]]);
      const full = { now: false };
      const log = vi.fn();
      const said = leftSaidWith(
        {
          get: (k: string) => kept.get(k),
          set: (k: string, value: unknown) => {
            if (full.now) throw new Error('disk full');
            kept.set(k, value);
          },
        } as never,
        's',
        log,
      );
      const now = (): MaskingOfSnapshot | undefined =>
        (kept.get(key) as { masking?: MaskingOfSnapshot }).masking;
      return { said, masking: now, log, full, kept };
    }

    it('keeps them, the rest as it was, and says all is said once a run closed whole alone', () => {
      const { said, masking, kept } = storeOf(MASKING);

      said.open();
      expect(masking()).toEqual({ ...MASKING, leftUnsaid: true });
      said.keep(left);
      expect(said.left()).toEqual([left]);
      expect(said.close([left], false)).toBeUndefined();
      expect(masking()).toEqual({ ...MASKING, leftUnsaid: true, notInSnapshot: [left] });
      expect(said.close([left], true)).toBeUndefined();
      expect(masking()).toEqual({ ...MASKING, notInSnapshot: [left] });
      said.open();
      expect(said.close([], true)).toBeUndefined();
      expect(kept.get(key)).toEqual({ orgId: 'org', masking: MASKING });
    });

    it('keeps with them the fields a resume leaves, past the end of its run', () => {
      const { said, masking } = storeOf(MASKING);

      said.open({ recognizedSince: ['Contact.Title'] });
      expect(said.close([], true)).toBeUndefined();
      expect(masking()).toEqual({ ...MASKING, recognizedSince: ['Contact.Title'] });
    });

    it('keeps that all is not said when the store takes no more, whatever comes after, and gives back why', () => {
      const { said, masking, log, full } = storeOf({ ...MASKING, leftUnsaid: true });
      full.now = true;

      said.keep(left);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('1 Contact record(s) snapshot s'));
      expect(said.close([left], true)).toBe('disk full');
      expect(said.close([], true)).toBe('disk full');
      expect(masking()).toEqual({ ...MASKING, leftUnsaid: true });
    });

    it('lets no resume write that its snapshot would take for whole, and says what to do', () => {
      const { said, full } = storeOf(MASKING);
      full.now = true;

      expect(() => said.open()).toThrow(
        /^The masking wrote nothing: .*snapshot s \(disk full\).*Resume it once this machine can write/,
      );
      // Said already by the run it carries on: there is nothing to keep.
      const open = storeOf({ ...MASKING, leftUnsaid: true });
      open.full.now = true;
      expect(() => open.said.open()).not.toThrow();
      expect(() => open.said.open({})).not.toThrow();
      expect(() => open.said.open({ recognizedSince: ['Contact.Title'] })).toThrow(/disk full/);
    });

    it('says that a snapshot which keeps nothing of its run could not be told what was left', () => {
      const { said, kept } = storeOf();

      said.open();
      said.keep(left);
      expect(said.close([], true)).toBeUndefined();
      expect(said.close([left], true)).toBe('it keeps nothing of its run');
      expect(kept.get(key)).toEqual({ orgId: 'org' });
    });
  });
});

describe('leftNotKeptSentence', () => {
  it('says why, what a verification says of it, and what can be verified; nothing of one kept', () => {
    expect(leftNotKeptSentence('s', undefined)).toBe('');
    const said = leftNotKeptSentence('s', 'disk full');
    expect(said).toMatch(/^ Snapshot s could not be told what the run left \(disk full\)/);
    expect(said).toContain('a verification of it says incomplete');
    expect(said).toContain('A new run');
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

  it('names no snapshot of a run that found no value to keep, and took none', () => {
    const lead = { ...tallyOf('Lead'), notInSnapshot: 1 };

    expect(snapshotSentence([lead], undefined)).toContain(
      ' 1 record(s) keep their values (Lead 1): no snapshot holds a copy of them, as they came ' +
        'once the run had found none to keep, and no restore could have given them back.',
    );
  });

  it('is empty when the snapshot held every row read, and every row it held was read', () => {
    expect(snapshotSentence([tallyOf()], 'run-snapshot')).toBe('');
  });
});
