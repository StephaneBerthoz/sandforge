import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CreatedMeanwhile,
  createdMeanwhileSentence,
  type MeanwhileOrg,
} from './createdMeanwhile.js';
import { HeldBySnapshot, type MaskedWork } from './heldBySnapshot.js';
import { LateRecords } from './lateRecords.js';
import { MAX_CHECKPOINT_REFUSED, progressSchema } from './MaskingCheckpointStore.js';
import type { IdPage } from './maskingPages.js';
import type { SliceBounds } from './slices/sliceStatement.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const idsOf = (...ns: number[]): string[] => ns.map(idOf);

/** The org's clock as the runs below begin. */
const NOW = '2026-11-04T12:00:00.900Z';
/** The hour before it, from which a run looks. */
const SINCE = '2026-11-04T11:00:00.900Z';
const BEFORE = '2026-11-04T10:59:59.000+0000';
const AFTER = '2026-11-04T12:00:30.000+0000';

/** An object of a run, before its first read unless told. */
function workOf(
  objectApiName = 'Contact',
  progress: Partial<MaskedWork['progress']> = {},
  total = 3,
): MaskedWork {
  return {
    tally: {
      objectApiName,
      total,
      masked: 0,
      nothingToMask: 0,
      refused: 0,
      unanswered: 0,
      done: true,
    },
    progress: { objectApiName, done: false, refused: [], ...progress },
  };
}

/** An org whose records created since a run began are these, given back `size` to a page. */
function orgOf(
  created: number[] = [],
  over: Partial<MeanwhileOrg<MaskedWork>> = {},
  size = 2,
): MeanwhileOrg<MaskedWork> & { asked: Array<{ of: string; bounds: SliceBounds }> } {
  const asked: Array<{ of: string; bounds: SliceBounds }> = [];
  return {
    asked,
    serverTime: vi.fn(async () => NOW),
    fields: async () => [{ name: 'Id' }, { name: 'CreatedDate' }],
    halted: () => false,
    page: async (of, bounds): Promise<IdPage> => {
      asked.push({ of: of.tally.objectApiName, bounds });
      const past = idsOf(...created).filter(
        (id) =>
          (bounds.afterId === undefined || id > bounds.afterId) &&
          (bounds.untilId === undefined || id <= bounds.untilId),
      );
      const rows = past.slice(0, size).map((Id) => ({ Id }));
      return { rows, ...(past.length > size ? { next: rows[size - 1]?.Id } : {}) };
    },
    ...over,
  };
}

/** Every record that came holds a value: a field of the rules is not one the user reads. */
const late = new LateRecords({
  fields: async () => [{ name: 'Id' }],
  runUser: async () => undefined,
  masked: async () => ({ select: 'Id', missing: ['Email'], rulesOf: () => [] }),
});

/** The snapshot of a run, holding these contacts, and what it was told is left. */
function copiesOf(
  ns: number[],
  { resumed = false, takenAt, damaged = false }: Record<string, unknown> = {},
): { copies: HeldBySnapshot; kept: ReturnType<typeof vi.fn>; read: ReturnType<typeof vi.fn> } {
  const kept = vi.fn();
  const read = vi.fn(async () => ({
    async *[Symbol.asyncIterator]() {
      yield ns.map((n) => ({ Id: idOf(n) }));
    },
  }));
  const copies = new HeldBySnapshot('s', {
    resumed: resumed === true,
    ...(typeof takenAt === 'string' ? { takenAt } : {}),
    rows: { kept: () => ns.length + (damaged === true ? 1 : 0), batches: read },
    said: { left: () => [], open: () => undefined, keep: kept, close: () => undefined },
  });
  return { copies, kept, read };
}

describe('CreatedMeanwhile', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse(NOW) });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('before the first read', () => {
    it('notes with each object the org’s time an hour before, asked once', async () => {
      const org = orgOf();
      const work = [workOf(), workOf('Lead')];

      await CreatedMeanwhile.of(work, org, late, undefined);

      expect(work.map(({ progress }) => progress.meanwhile)).toEqual([
        { since: SINCE, records: 0, ids: [] },
        { since: SINCE, records: 0, ids: [] },
      ]);
      expect(org.serverTime).toHaveBeenCalledTimes(1);
      // As a checkpoint and a journal keep it.
      expect(progressSchema.parse(work[0].progress)).toEqual(work[0].progress);
    });

    it.each([
      ['refuses it', async () => Promise.reject(new Error('ECONNRESET'))],
      ['answers no date', async () => 'soon'],
    ])('takes this machine’s clock an hour back when the org %s', async (_what, serverTime) => {
      const work = workOf();

      await CreatedMeanwhile.of([work], orgOf([], { serverTime }), late, undefined);

      expect(work.progress.meanwhile?.since).toBe(SINCE);
    });

    it('looks from an hour before its snapshot began to be read, on the org’s clock', async () => {
      // This machine is three hours ahead of the org: its snapshot began 40 minutes ago on both.
      vi.setSystemTime(Date.parse('2026-11-04T15:00:00.900Z'));
      const org = orgOf();
      const work = [workOf(), workOf('Lead')];
      const { copies } = copiesOf([1], { takenAt: '2026-11-04T14:20:00.900Z' });

      await CreatedMeanwhile.of(work, org, late, copies);

      expect(work.map(({ progress }) => progress.meanwhile?.since)).toEqual([
        '2026-11-04T10:20:00.900Z',
        '2026-11-04T10:20:00.900Z',
      ]);
      expect(org.serverTime).toHaveBeenCalledTimes(1);
    });

    it('looks from an hour before now, of a snapshot that did not keep when it began', async () => {
      const work = workOf();

      await CreatedMeanwhile.of([work], orgOf(), late, copiesOf([1]).copies);

      expect(work.progress.meanwhile?.since).toBe(SINCE);
    });

    it('keeps, for a resume, when the first run began, without asking the org', async () => {
      const org = orgOf();
      const meanwhile = { since: '2026-11-03T08:00:00.000Z', records: 1, ids: idsOf(7) };
      const work = workOf('Contact', { afterId: idOf(2), meanwhile });

      await CreatedMeanwhile.of([work], org, late, undefined);

      expect(work.progress.meanwhile).toEqual(meanwhile);
      expect(org.serverTime).not.toHaveBeenCalled();
    });

    it('takes, for the resume of a run that kept no date, its snapshot’s, an hour back', async () => {
      const work = workOf('Contact', { afterId: idOf(2) });
      const { copies } = copiesOf([1], { resumed: true, takenAt: '2026-11-04T10:00:00.000Z' });

      await CreatedMeanwhile.of([work], orgOf(), late, copies);

      expect(work.progress.meanwhile?.since).toBe('2026-11-04T09:00:00.000Z');
    });
  });

  describe('of a run that keeps no value', () => {
    it('reads its pages with the creation date, takes it off the rows, and holds the records created since alone', async () => {
      const org = orgOf();
      const work = workOf();
      const run = await CreatedMeanwhile.of([work], org, late, undefined);
      const rows = [
        { Id: idOf(1), Email: 'a', CreatedDate: BEFORE },
        { Id: idOf(2), Email: 'b', CreatedDate: AFTER },
        { Id: idOf(3), Email: 'c', CreatedDate: null },
      ];

      expect(await run.select('Contact', 'Id, Email')).toBe('Id, Email, CreatedDate');
      run.pageRead(work.progress, rows);

      expect(rows).toEqual([
        { Id: idOf(1), Email: 'a' },
        { Id: idOf(2), Email: 'b' },
        { Id: idOf(3), Email: 'c' },
      ]);
      // One the org gave no date of was read all the same.
      expect(work.progress.meanwhile).toMatchObject({ records: 2, ids: idsOf(2, 3) });
    });

    it('counts and names those it did not read, page after page, and puts them with what a resume tries again', async () => {
      const org = orgOf([2, 4, 5, 6, 9]);
      const since = { since: SINCE, records: 0, ids: [] };
      const work = workOf('Contact', { refused: idsOf(4), meanwhile: since });
      const run = await CreatedMeanwhile.of([work], org, late, undefined);
      await run.select('Contact', 'Id');
      run.pageRead(work.progress, [{ Id: idOf(2), CreatedDate: AFTER }]);

      expect(await run.count([work], false)).toEqual([]);

      expect(work.tally).toMatchObject({ createdDuring: 3, createdDuringIds: idsOf(5, 6, 9) });
      expect(work.progress.refused).toEqual(idsOf(4, 5, 6, 9));
      // A page with none it left is read by Id alone; what the others hold is read too.
      expect(org.asked.map(({ bounds }) => bounds)).toEqual([
        { createdSince: SINCE },
        { createdSince: SINCE, afterId: idOf(4) },
        { createdSince: SINCE, afterId: idOf(4) },
        { createdSince: SINCE, afterId: idOf(6) },
        { createdSince: SINCE, afterId: idOf(6) },
      ]);
      // Its resume reads them by Id: it does not count them again.
      const again = workOf('Contact', { ...work.progress });
      const resume = await CreatedMeanwhile.of([again], org, late, undefined);
      expect(await resume.count([again], false)).toEqual([]);
      expect(again.tally).not.toHaveProperty('createdDuring');
    });

    it('counts every record of more than a resume tries again by Id, and keeps one more than that', async () => {
      const many = Array.from({ length: MAX_CHECKPOINT_REFUSED + 50 }, (_, i) => i + 1);
      const work = workOf();
      const run = await CreatedMeanwhile.of([work], orgOf(many, {}, 500), late, undefined);

      await run.count([work], false);

      expect(work.tally.createdDuring).toBe(many.length);
      expect(work.tally.createdDuringIds).toHaveLength(MAX_CHECKPOINT_REFUSED);
      // Past what a checkpoint keeps, so that no resume is offered over a part of them.
      expect(work.progress.refused).toHaveLength(MAX_CHECKPOINT_REFUSED + 1);
    });

    it('says it cannot tell, of a resume, when the run before read more of them than it kept by Id', async () => {
      const work = workOf('Contact', {
        meanwhile: { since: SINCE, records: MAX_CHECKPOINT_REFUSED + 1, ids: idsOf(1) },
      });
      const run = await CreatedMeanwhile.of([work], orgOf([5]), late, undefined);

      expect(await run.count([work], false)).toEqual([
        {
          objectApiName: 'Contact',
          why: 'the run it resumes read more recent records than it keeps by Id',
        },
      ]);
      expect(work.tally).not.toHaveProperty('createdDuring');
    });

    it('leaves out one that holds nothing to mask, and counts who created the others', async () => {
      const colleague = '005000000000002AAA';
      const user = '005000000000001AAA';
      const asked: string[] = [];
      const org = orgOf([4, 5, 6], {
        page: async (_of, _bounds, fields) => {
          asked.push(fields);
          return {
            rows: [
              { Id: idOf(4), CreatedById: user, Email: null },
              { Id: idOf(5), CreatedById: user, Email: 'person5@example.com' },
              { Id: idOf(6), CreatedById: colleague, Email: 'person6@example.com' },
            ],
          };
        },
      });
      const emailMasked = new LateRecords({
        fields: async () => [{ name: 'Id' }, { name: 'CreatedById' }],
        runUser: async () => user,
        masked: async () => ({
          select: 'Id, Email',
          missing: [],
          rulesOf: () => [
            { objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake', config: {} },
          ],
        }),
      });
      const work = workOf();
      const run = await CreatedMeanwhile.of([work], org, emailMasked, undefined);

      expect(await run.count([work], false)).toEqual([]);

      expect(asked).toEqual(['Id', 'Id, CreatedById, Email']);
      expect(work.tally).toMatchObject({
        createdDuring: 2,
        createdDuringIds: idsOf(5, 6),
        createdByRunUser: 1,
      });
      expect(work.progress.refused).toEqual(idsOf(5, 6));
    });

    it('looks, in an object it had counted empty, no further than it stands', async () => {
      const org = orgOf([1, 5]);
      const stood = workOf('Contact', { afterId: idOf(3) }, 0);
      const never = workOf('Lead', {}, 0);
      const run = await CreatedMeanwhile.of([stood, never], org, late, undefined);
      stood.progress.meanwhile = { since: SINCE, records: 0, ids: [] };

      await run.count([stood, never], false);

      // What comes after is read on from there apart (`filledSince.ts`).
      const read = { of: 'Contact', bounds: { createdSince: SINCE, untilId: idOf(3) } };
      expect(org.asked).toEqual([read, read]);
      expect(stood.tally.createdDuringIds).toEqual(idsOf(1));
    });
  });

  describe('of a run that keeps the values first', () => {
    it('reads no date with its pages, and leaves those its snapshot holds no copy of, each once', async () => {
      const work = workOf('Contact', { notInSnapshot: { records: 1, ids: idsOf(4) } });
      work.tally.notInSnapshot = 1;
      work.tally.notInSnapshotIds = idsOf(4);
      const { copies, kept } = copiesOf([1, 2]);
      const run = await CreatedMeanwhile.of([work], orgOf([2, 4, 5]), late, copies);

      expect(await run.select('Contact', 'Id, Email')).toBe('Id, Email');
      expect(await run.count([work], false)).toEqual([]);

      expect(work.tally).toMatchObject({ notInSnapshot: 2, notInSnapshotIds: idsOf(4, 5) });
      expect(work.tally).not.toHaveProperty('createdDuring');
      // Not what its resume tries again: no restore could give their values back.
      expect(work.progress.refused).toEqual([]);
      expect(kept).toHaveBeenCalledWith({ objectApiName: 'Contact', records: 2, ids: idsOf(4, 5) });
    });

    it('reads its snapshot again only once a record came', async () => {
      const { copies, read } = copiesOf([1, 2]);
      const work = workOf();
      const run = await CreatedMeanwhile.of([work], orgOf([]), late, copies);

      expect(await run.count([work], false)).toEqual([]);

      expect(read).not.toHaveBeenCalled();
    });

    it('says it cannot tell when its snapshot is not read again whole', async () => {
      const work = workOf();
      const { copies } = copiesOf([1, 2], { damaged: true });
      const run = await CreatedMeanwhile.of([work], orgOf([5]), late, copies);

      expect(await run.count([work], false)).toEqual([
        { objectApiName: 'Contact', why: 'its snapshot could not be read again' },
      ]);
      expect(work.tally).toMatchObject({ createdUntold: true });
    });
  });

  describe('what it cannot look for', () => {
    it('is not looked for by a run stopped with records left, whose resume does it', async () => {
      const org = orgOf([5]);
      const work = workOf();
      const run = await CreatedMeanwhile.of([work], org, late, undefined);

      expect(await run.count([work], true)).toEqual([]);
      expect(org.asked).toEqual([]);
      expect(work.tally).not.toHaveProperty('createdUntold');
    });

    it('is said of an object that dates no record, whose pages are read without', async () => {
      const work = workOf('Event__x');
      const org = orgOf([5], { fields: async () => [{ name: 'Id' }] });
      const run = await CreatedMeanwhile.of([work], org, late, undefined);

      expect(await run.select('Event__x', 'Id')).toBe('Id');
      expect(await run.count([work], false)).toEqual([
        { objectApiName: 'Event__x', why: 'the user reads no CreatedDate on it', undated: true },
      ]);
      expect(org.asked).toEqual([]);
    });

    it('is said of an object whose read the org refuses, the others counted still', async () => {
      const lead = workOf('Lead');
      const contact = workOf();
      const org = orgOf([5]);
      const { page } = org;
      org.page = async (of, bounds, fields) => {
        if (of === lead) throw new Error('QUERY_TIMEOUT: running for too long.');
        return page(of, bounds, fields);
      };
      const run = await CreatedMeanwhile.of([lead, contact], org, late, undefined);

      expect(await run.count([lead, contact], false)).toEqual([
        { objectApiName: 'Lead', why: 'QUERY_TIMEOUT: running for too long' },
      ]);
      expect(lead.tally.createdUntold).toBe(true);
      expect(contact.tally).toMatchObject({ createdDuring: 1 });
      expect(contact.tally).not.toHaveProperty('createdUntold');
    });

    it('leaves what it had found when a cancel stops it between two pages, and says it did not look past it', async () => {
      let pages = 0;
      const org = orgOf([5, 6, 7], { halted: () => pages > 0 });
      const { page } = org;
      org.page = async (of, bounds, fields) => {
        pages += 1;
        return page(of, bounds, fields);
      };
      const work = workOf();
      const run = await CreatedMeanwhile.of([work], org, late, undefined);

      expect(await run.count([work], false)).toEqual([
        { objectApiName: 'Contact', why: 'the run was stopped first' },
      ]);
      expect(work.tally).toMatchObject({ createdDuring: 2, createdDuringIds: idsOf(5, 6) });
    });

    it('is said of a resume whose first run kept neither date nor value', async () => {
      const work = workOf('Contact', { afterId: idOf(2) });
      const run = await CreatedMeanwhile.of([work], orgOf([5]), late, undefined);

      expect(await run.count([work], false)).toEqual([
        { objectApiName: 'Contact', why: 'the run it resumes did not keep when it began' },
      ]);
    });
  });
});

describe('createdMeanwhileSentence', () => {
  const left = workOf();
  left.tally.createdDuring = 2;

  it('says nothing of a run that left none and looked everywhere', () => {
    expect(createdMeanwhileSentence([workOf()], [], false)).toBe('');
  });

  it('counts those left per object, and says to run again where no resume masks them', () => {
    expect(createdMeanwhileSentence([left, workOf('Lead')], [], true)).toBe(
      ' 2 record(s) were created while the run was under way, too late for it to mask them ' +
        '(Contact 2): they keep their values.',
    );
    expect(createdMeanwhileSentence([left], [], false)).toContain('Run it again to mask them.');
  });

  it('says what it could not tell, why, and what to do of each kind', () => {
    const refused = { objectApiName: 'Lead', why: 'QUERY_TIMEOUT' };
    const undated = { objectApiName: 'Event__x', why: 'no date', undated: true as const };

    const both = createdMeanwhileSentence([], [refused, undated], true);
    expect(both).toContain(
      'could not check whether records were created in Lead (QUERY_TIMEOUT), Event__x (no date) ' +
        'while it was under way. Any that were keep their values. Run it again to know',
    );
    expect(both).toContain('while nothing else writes to the org');
    // A new run would tell no more of an object that dates no record.
    expect(createdMeanwhileSentence([], [undated], true)).not.toContain('Run it again');
  });
});
