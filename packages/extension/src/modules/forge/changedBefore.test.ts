import { describe, expect, it, vi } from 'vitest';

import { asItWas, ChangedBefore, linesOf, changesBefore } from './changedBefore.js';
import { lastModifiedOf } from './changedWhileWriting.js';

const RUN = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const INTEGRATION = '005000000000003AAA';
const STARTED = Date.parse('2026-12-30T10:00:00.000Z');
/** A date the org gives, `seconds` after the run began. */
const at = (seconds: number): string =>
  new Date(STARTED + seconds * 1_000).toISOString().replace('Z', '+0000');
const idOf = (n: number): string => `003000000000${String(100 + n)}AAA`;

/** Record `n`, made by the run as it began, last modified `seconds` later by `by`. */
const row = (n: number, seconds = 0, by = RUN): Record<string, unknown> => ({
  Id: idOf(n),
  CreatedDate: at(0),
  CreatedById: RUN,
  LastModifiedDate: at(seconds),
  LastModifiedById: by,
});
const many = (count: number, seconds: number, by: string) =>
  Array.from({ length: count }, (_, n) => row(n + 1, seconds, by));

/** One run, and the lines its journal was given. */
function started(atMost?: number) {
  const keepStamps = vi.fn<(line: string) => void>();
  return {
    before: new ChangedBefore(new Date(STARTED), linesOf({ keepStamps }), atMost),
    /** What the lines say of the records of an object. */
    kept: () => keepStamps.mock.calls.flatMap(([line]) => lastModifiedOf(line) ?? []),
  };
}

describe('ChangedBefore', () => {
  it('keeps, in the journal and for the result, the records someone else had changed', () => {
    const { before, kept } = started();
    before.found('Contact', [row(1), row(2, 60, COLLEAGUE), row(3, 60)]);

    const found = [
      {
        objectApiName: 'Contact',
        records: 0,
        by: [],
        before: [{ id: idOf(2), at: at(60), by: COLLEAGUE }],
      },
    ];
    expect(kept()).toEqual(found);
    expect(before.with()).toEqual({ lastModified: found });
  });

  it.each([
    ['dated before the run, as in its source', row(1, -86_400, COLLEAGUE)],
    ['changed in the save that made it', row(1, 1, COLLEAGUE)],
    ['whose org names no user', { ...row(1, 60), LastModifiedById: undefined }],
    ['whose org says no date', { Id: idOf(1) }],
  ])('keeps nothing of a record %s', (_, record) => {
    const { before, kept } = started();
    before.found('Contact', [record]);
    expect(kept()).toEqual([]);
    expect(before.with()).toEqual({});
  });

  it('keeps nothing of what an automation changed of nearly all a call within seconds, and what a colleague did', () => {
    const { before, kept } = started();
    before.found('Contact', [...many(20, 5, INTEGRATION), row(21, 60, COLLEAGUE)]);
    expect(kept().flatMap((object) => object.before?.map(({ by }) => by))).toEqual([COLLEAGUE]);
  });

  it('keeps a change once, however often it is read, and each of two', () => {
    const { before } = started();
    before.found('Contact', [row(1, 60, COLLEAGUE)]);
    before.found('Contact', [row(1, 60, COLLEAGUE)]);
    before.found('Contact', [row(1, 90, INTEGRATION)]);
    expect(before.with().lastModified?.[0]?.before?.map(({ by }) => by)).toEqual([
      COLLEAGUE,
      INTEGRATION,
    ]);
  });

  it('holds none for the result past what it holds of ids, its journal keeping them', () => {
    const { before, kept } = started(1);
    before.found('Contact', [row(1, 60, COLLEAGUE), row(2, 60, COLLEAGUE)]);
    before.found('Contact', [row(3, 60, COLLEAGUE)]);
    expect(before.with()).toEqual({});
    expect(kept().flatMap((object) => object.before ?? [])).toHaveLength(3);
  });

  it('gives a record the run wrote to last as someone else had left it, and any other as it is', () => {
    const { before } = started();
    before.found('Contact', [row(1, 60, COLLEAGUE), row(2, 60, COLLEAGUE)]);

    expect(before.asFound('Contact', row(1, 90))).toEqual(row(1, 60, COLLEAGUE));
    const changedSince = row(2, 120, INTEGRATION);
    expect(before.asFound('Contact', changedSince)).toBe(changedSince);
    const untouched = row(3, 90);
    expect(before.asFound('Contact', untouched)).toBe(untouched);
  });

  it("adds its changes to the count of the run, but for those the count tells for the automation's", () => {
    const { before } = started();
    before.found('Contact', many(20, 60, INTEGRATION));
    before.found('Case', [row(30, 60, COLLEAGUE)]);
    const contacts = {
      objectApiName: 'Contact',
      records: 20,
      by: [{ userId: INTEGRATION, records: 20, soon: 0 }],
    };
    const cases = { objectApiName: 'Case', records: 1, by: [] };

    expect(before.with([contacts, cases]).lastModified).toEqual([
      contacts,
      { ...cases, before: [{ id: idOf(30), at: at(60), by: COLLEAGUE }] },
    ]);
  });
});

describe('changesBefore', () => {
  it('gathers what every part and the count say of a record, by its key, once each', () => {
    const change = { id: idOf(1), at: at(60), by: COLLEAGUE };
    const later = { ...change, at: at(90) };
    const object = { objectApiName: 'Contact', records: 0, by: [] };
    const by = changesBefore([
      { ...object, before: [change] },
      { ...object, before: [change, later] },
      { ...object, objectApiName: 'Account' },
    ]);
    expect([...by.keys()]).toEqual(['Contact']);
    expect(by.get('Contact')?.get(idOf(1).slice(0, 15))).toEqual([change, later]);
  });
});

describe('asItWas', () => {
  it('is the change found, on a record created when and by whom the org says', () => {
    const change = { creator: RUN, created: STARTED, modifier: RUN, modified: STARTED + 90_000 };
    const before = { id: idOf(1), at: at(60), by: COLLEAGUE };
    expect(asItWas(change, before)).toEqual({
      creator: RUN,
      created: STARTED,
      modifier: COLLEAGUE,
      modified: STARTED + 60_000,
    });
    expect(asItWas(undefined, before)).toMatchObject({ created: Number.NaN, modifier: COLLEAGUE });
  });
});
