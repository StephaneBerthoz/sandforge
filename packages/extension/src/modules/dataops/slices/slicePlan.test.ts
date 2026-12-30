import { describe, expect, it } from 'vitest';
import { MAX_SLICES_PER_SET } from '@sandforge/shared';

import {
  bytesWords,
  diskNeeded,
  END_OF_OBJECT_REQUESTS,
  firstSliceRequests,
  LAST_CHECK_REQUESTS,
  lateReadsOf,
  planSlices,
  sliceRequests,
  slicesFor,
  wholeRunRequests,
  withReadsBefore,
} from './slicePlan.js';

describe('slicePlan', () => {
  it('cuts the rows into slices of a size, one at least, which finds the object empty', () => {
    expect(slicesFor(3412877, 1_000_000)).toBe(4);
    expect(slicesFor(3002, 1000)).toBe(4);
    expect(slicesFor(1000, 1000)).toBe(1);
    expect(slicesFor(0, 1000)).toBe(1);
  });

  it('counts a slice as its pages, the clock, what changed since each, its updates and its duplicate reads', () => {
    expect(sliceRequests(1000, 2000, { masking: true })).toBe(1 + 1 + 1 + 5);
    expect(sliceRequests(1000, 500, { masking: true, duplicateRule: true })).toBe(
      2 + 1 + 2 + 5 + 3,
    );
    expect(sliceRequests(1000, 2000, { masking: false })).toBe(2);
    // With the lookups and the people of its texts, read for each batch it writes.
    expect(sliceRequests(1000, 2000, { masking: true, peopleReads: 3 })).toBe(
      1 + 1 + 1 + 5 + 5 * 3,
    );
    expect(sliceRequests(150, 2000, { masking: true, peopleReads: 2 })).toBe(1 + 1 + 1 + 1 + 2);
  });

  it('plans a masking run: slices, requests in parts, no Bulk batch, the disk and the time', () => {
    const plan = planSlices(
      [{ objectApiName: 'Contact', rows: 3002, fields: 8 }],
      1000,
      2000,
      'masking',
    );

    expect(plan.objects).toEqual([{ objectApiName: 'Contact', size: 1000, slices: 4 }]);
    // Three full slices of one page, the rest's page, the read that finds the end.
    expect(plan.parts.snapshots).toBe(3 + 1 + 1);
    expect(plan.parts.updates).toBe(Math.ceil(3002 / 200));
    // The count before, the clock before each slice and before the read that finds the end, the
    // two counts of rows created meanwhile, the two pages all of them would fill, and what changed
    // since each slice's page; of the run, the org's clock and its id.
    expect(plan.parts.reads).toBe(1 + 4 + 1 + 2 + 2 + 4 + 2);
    expect(plan.requests).toBe(plan.parts.snapshots + plan.parts.updates + plan.parts.reads);
    expect(plan.diskBytes).toBe(3002 * (48 + 64 * 8));
    expect(plan.seconds).toBeGreaterThan(0);
    expect(plan.tooMany).toEqual([]);
  });

  it('plans the updates slice by slice, and for each the reads of whom the texts are about', () => {
    const cases = { objectApiName: 'Case', rows: 250, fields: 2, peopleReads: 3 };
    const contacts = { objectApiName: 'Contact', rows: 250, fields: 3 };
    const plan = planSlices([cases, contacts], 100, 2000, 'masking');

    // Three slices each, of a hundred records or less: one update a slice.
    expect(plan.parts.updates).toBe(3 + 3);
    const each = 1 + 3 + 1 + 2 + 1 + 3;
    expect(plan.parts.reads).toBe(each + 3 * 3 + each + 2);
    expect(planSlices([cases], 100, 2000, 'backup').parts.reads).toBe(3 + 2);
  });

  it('plans a backup with no update, and names the objects past the slices a set holds', () => {
    const plan = planSlices(
      [
        {
          objectApiName: 'Task',
          rows: (MAX_SLICES_PER_SET + 1) * 100,
          fields: 30,
          approximate: true,
        },
        { objectApiName: 'Lead', rows: 10, fields: 30 },
      ],
      100,
      2000,
      'backup',
    );

    expect(plan.parts.updates).toBe(0);
    expect(plan.tooMany).toEqual(['Task']);
    expect(plan.objects[0]).toMatchObject({ approximate: true, slices: MAX_SLICES_PER_SET + 1 });
  });

  it('wants a tenth more disk free than the snapshots take, and says bytes as a person reads them', () => {
    expect(diskNeeded(1000)).toBe(1100);
    expect(bytesWords(800)).toBe('800 bytes');
    expect(bytesWords(80 * 1024)).toBe('80 KB');
    expect(bytesWords(1.2 * 1024 ** 3)).toBe('1.2 GB');
  });

  it('reaches the first slice of a run by its set opened, the objects with nothing left read to their end, and that slice', () => {
    const run = { size: 1000, pageSize: 2000, resumes: false };
    const contacts = { rows: 3002, duplicateRule: true, peopleReads: 2 };
    const slice = sliceRequests(1000, 2000, { masking: true, duplicateRule: true, peopleReads: 2 });

    expect(firstSliceRequests([contacts], run)).toBe(2 + slice);
    expect(firstSliceRequests([contacts], { ...run, resumes: true })).toBe(slice);
    // One with no row counted is read once; one a set's slices hold whole, never.
    expect(firstSliceRequests([{ rows: 0 }, contacts], run)).toBe(
      2 + END_OF_OBJECT_REQUESTS + slice,
    );
    expect(firstSliceRequests([{ rows: 0, ended: true }, contacts], run)).toBe(2 + slice);
    // A slice of what is left, when less than a slice is.
    expect(firstSliceRequests([{ rows: 10 }], { ...run, resumes: true })).toBe(1 + 1 + 1 + 1);
  });

  it('reaches the last check of a set with no slice left', () => {
    const run = { size: 1000, pageSize: 2000, resumes: true };

    expect(firstSliceRequests([{ rows: 0, ended: true }, { rows: 0 }], run)).toBe(
      END_OF_OBJECT_REQUESTS + 2 * LAST_CHECK_REQUESTS,
    );
  });

  it('sends the records the org refused again before anything else, in the plan and in the least a run takes', () => {
    const run = { size: 1000, pageSize: 2000, resumes: true, before: 20 };
    const cost = planSlices(
      [{ objectApiName: 'Contact', rows: 10, fields: 8 }],
      1000,
      2000,
      'masking',
    );
    const retries = { updates: 2, reads: 3 };
    const plain = withReadsBefore(cost, [{ rows: 10 }], run);

    const plan = withReadsBefore(cost, [{ rows: 10, retries }], run);

    expect(firstSliceRequests([{ rows: 10, retries }], run)).toBe(
      5 + firstSliceRequests([{ rows: 10 }], run),
    );
    // Those of an object with nothing else left go first too.
    expect(firstSliceRequests([{ rows: 0, ended: true, retries }], run)).toBe(
      5 + LAST_CHECK_REQUESTS,
    );
    expect(plan.firstSlice).toBe(plain.firstSlice! + 5);
    expect(plan.requests).toBe(plain.requests + 5);
    expect(plan.parts).toEqual({
      ...plain.parts,
      updates: plain.parts.updates + 2,
      reads: plain.parts.reads + 3,
    });
  });

  it('counts what a masking of whole objects sends after its reads, none where no record is held', () => {
    // Its count, its look for what came meanwhile, a page of its snapshot and
    // one it is masked from, two updates; the org's id and its clock.
    expect(wholeRunRequests([{ rows: 250 }], 2000)).toBe(2 + 2 + 2 + 2);
    // Of 4,000 records, a third page finds the end; in production, 500 a page.
    expect(wholeRunRequests([{ rows: 4000 }], 2000)).toBe(2 + 2 + 3 + 20 + 2);
    expect(wholeRunRequests([{ rows: 1200 }], 500)).toBe(2 + 1 + 3 + (3 + 3 + 1) + 2);
    // Whom the texts are about is read before each update, the rules' writes once.
    expect(wholeRunRequests([{ rows: 250, peopleReads: 3 }], 2000)).toBe(6 + 2 * 4);
    expect(wholeRunRequests([{ rows: 250, duplicateRule: true }], 2000)).toBe(8 + 3);
    // An object that holds none is counted, and looked at as the run ends.
    expect(wholeRunRequests([{ rows: 250 }, { rows: 0, duplicateRule: true }], 2000)).toBe(8 + 2);
    expect(wholeRunRequests([{ rows: 0 }], 2000)).toBe(0);
  });

  it('counts with a plan what is sent before it writes, and says the least a run takes', () => {
    const rows = 3002;
    const cost = planSlices([{ objectApiName: 'Contact', rows, fields: 8 }], 1000, 2000, 'masking');
    const run = { size: 1000, pageSize: 2000, resumes: false, before: 20 };

    const plan = withReadsBefore(cost, [{ rows }], run);

    expect(plan.requests).toBe(cost.requests + 20);
    expect(plan.parts).toEqual({ ...cost.parts, reads: cost.parts.reads + 20 });
    expect(plan.firstSlice).toBe(20 + 1 + firstSliceRequests([{ rows }], run));
    // A resume counts again what came in an object read to its end, in two reads.
    const ended = [{ rows: 0, ended: true }];
    const resumed = { ...run, resumes: true };
    expect(withReadsBefore(cost, ended, resumed).firstSlice).toBe(20 + 2 + LAST_CHECK_REQUESTS);
  });

  it('counts the last check at the most it reads, twice of an object a resume checks first', () => {
    const run = { size: 1000, pageSize: 2000, resumes: true, before: 20 };
    const cost = planSlices([{ objectApiName: 'Lead', rows: 0, fields: 2 }], 1000, 2000, 'masking');
    const lateReads = lateReadsOf(4000);
    expect([lateReads, lateReadsOf(3999), lateReadsOf(1), lateReadsOf(0)]).toEqual([3, 2, 1, 0]);
    const plain = withReadsBefore(cost, [{ rows: 0, ended: true }], run);

    const once = withReadsBefore(cost, [{ rows: 0, ended: true, lateReads }], run);
    const twice = withReadsBefore(
      cost,
      [{ rows: 0, ended: true, lateReads, checkedFirst: true }],
      run,
    );

    expect(once.firstSlice).toBe(plain.firstSlice! + 3);
    expect(once.requests).toBe(plain.requests + 3);
    expect(twice.firstSlice).toBe(plain.firstSlice! + 6);
    expect(twice.requests).toBe(plain.requests + 6);
    expect(twice.parts.reads).toBe(plain.parts.reads + 6);
    // With rows still to mask, the first slice comes before that check.
    expect(firstSliceRequests([{ rows: 10, lateReads }], run)).toBe(
      firstSliceRequests([{ rows: 10 }], run),
    );
  });
});
