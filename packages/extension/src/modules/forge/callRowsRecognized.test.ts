import { describe, expect, it, vi } from 'vitest';

import { newPrintKey, printsOf, type PrintedRow } from '../../core/common/rowPrints';
import {
  callRowsAmong,
  fieldsToCompare,
  rowsOfCalls,
  type CallCandidate,
  type PrintableField,
  type PrintedCall,
} from './callRowsRecognized';
import type { OtherRun } from './runsBesideCalls';

const KEY = newPrintKey();
const WENT = Date.parse('2026-03-01T08:30:00.000Z');
const ENDED = WENT + 10 * 60_000;

const FIELDS: PrintableField[] = [
  { name: 'Name', type: 'string' },
  { name: 'Phone', type: 'phone' },
  { name: 'Rating', type: 'picklist' },
  { name: 'Secret__c', type: 'encryptedstring' },
  { name: 'Code__c', type: 'string', calculated: true },
];

const call = (rows: PrintedRow[], went = WENT): PrintedCall => {
  const prints = printsOf(KEY, 'Account', rows);
  if (!prints) throw new Error('no row prints');
  return { objectApiName: 'Account', prints, went, ended: went + 10 * 60_000 };
};

/** Records of the org, `seconds` after the call went: their ids are their places. */
const org = (records: Array<{ seconds: number; changed?: number; row: PrintedRow }>) => ({
  candidates: records.map(({ seconds, changed = 0 }, at): CallCandidate => ({
    id: `00100000000000${at}AAA`,
    created: WENT + seconds * 1_000,
    modified: WENT + (seconds + changed) * 1_000,
  })),
  values: new Map(records.map(({ row }, at) => [`00100000000000${at}`, row])),
});

/** Which records, by place, are told to be the calls', and which hold a row's values with no proof. */
const told = (
  calls: PrintedCall[],
  records: Array<{ seconds: number; changed?: number; row: PrintedRow }>,
  readAt = ENDED,
) => {
  const { candidates, values } = org(records);
  const { ofCall, alike } = callRowsAmong(calls, candidates, values, FIELDS, readAt);
  const places = (ids: ReadonlySet<string>): number[] =>
    [...ids].map((id) => Number(id.slice(14, 15))).sort();
  return { ofCall: places(ofCall), alike: places(alike) };
};

const ACME = { Name: 'Acme', Phone: '01' };
const GLOBEX = { Name: 'Globex', Phone: '02' };
const INITECH = { Name: 'Initech', Phone: '03' };

describe('the records of a call no answer came for', () => {
  it('are those that hold the values of its rows, made in one save', () => {
    expect(
      told(
        [call([ACME, GLOBEX, INITECH])],
        [
          { seconds: 40, row: { Name: 'acme ', Phone: '01' } },
          { seconds: 40, row: GLOBEX },
          { seconds: 41, row: INITECH },
          { seconds: 40, row: { Name: 'Hooli', Phone: '04' } },
        ],
      ),
    ).toEqual({ ofCall: [0, 1, 2], alike: [] });
  });

  it('are none while the org may still be running the call', () => {
    expect(
      told(
        [call([ACME, GLOBEX])],
        [
          { seconds: 40, row: ACME },
          { seconds: 40, row: GLOBEX },
        ],
        ENDED - 1,
      ),
    ).toEqual({ ofCall: [], alike: [] });
  });

  it('are never one alone: a person types in the row of an import that seemed to have failed', () => {
    expect(told([call([ACME])], [{ seconds: 300, row: ACME }])).toEqual({ ofCall: [], alike: [0] });
    expect(
      told(
        [call([ACME, GLOBEX])],
        [
          { seconds: 300, row: ACME },
          { seconds: 330, row: GLOBEX },
        ],
      ),
    ).toEqual({ ofCall: [], alike: [0, 1] });
  });

  it('leave with the rest the row a person typed beside those the call wrote', () => {
    // The call wrote both; someone typed one of them again, by hand.
    expect(
      told(
        [call([ACME, GLOBEX, INITECH])],
        [
          { seconds: 40, row: ACME },
          { seconds: 40, row: GLOBEX },
          { seconds: 40, row: INITECH },
          { seconds: 300, row: ACME },
        ],
      ),
    ).toEqual({ ofCall: [1, 2], alike: [0, 3] });
  });

  it('are none of a file loaded again beside them, nor of one loaded in batches', () => {
    const rows = [ACME, GLOBEX, INITECH, { Name: 'Hooli', Phone: '04' }];
    expect(
      told(
        [call(rows)],
        [
          ...rows.map((row) => ({ seconds: 40, row })),
          ...rows.map((row) => ({ seconds: 200, row })),
        ],
      ),
    ).toEqual({ ofCall: [], alike: [0, 1, 2, 3, 4, 5, 6, 7] });
    expect(
      told(
        [call(rows)],
        rows.map((row, at) => ({ seconds: at < 2 ? 200 : 210, row })),
      ),
    ).toEqual({ ofCall: [], alike: [0, 1, 2, 3] });
  });

  it('are none that someone changed since, and none before the call went or past its end', () => {
    const rows = [ACME, GLOBEX, INITECH];
    expect(
      told(
        [call(rows)],
        [
          { seconds: 40, row: ACME, changed: 60 },
          { seconds: 40, row: GLOBEX },
          { seconds: 40, row: INITECH },
        ],
      ),
    ).toEqual({ ofCall: [1, 2], alike: [0] });
    expect(
      told(
        [call(rows)],
        rows.map((row) => ({ seconds: -10, row })),
      ),
    ).toEqual({
      ofCall: [],
      alike: [],
    });
    expect(
      told(
        [call(rows)],
        rows.map((row) => ({ seconds: 601, row })),
        ENDED + 60_000,
      ),
    ).toEqual({
      ofCall: [],
      alike: [],
    });
  });

  it('are told of no call whose object another run may have written meanwhile, and are said to be alike', () => {
    const one = call([ACME, GLOBEX, INITECH]);
    const rows = [ACME, GLOBEX, INITECH].map((row) => ({ seconds: 40, row }));
    expect(told([one], rows)).toEqual({ ofCall: [0, 1, 2], alike: [] });

    const { candidates, values } = org(rows);
    const from = WENT + 30_000;
    const run = { ids: [], idsUntold: true as const, action: 'sync_execute', from };
    const beside = [{ ...run, to: from + 60_000 }];
    const found = callRowsAmong([{ ...one, beside }], candidates, values, FIELDS, ENDED);
    expect(found.ofCall.size).toBe(0);
    expect([...found.alike]).toEqual(candidates.map(({ id }) => id));
    expect([...found.beside.keys()]).toEqual([...found.alike]);
    expect([...found.beside.values()].flat().map(({ action }) => action)).toEqual(
      candidates.map(() => 'sync_execute'),
    );
  });

  it('are told of a call another run began after they were made, or that wrote other objects', () => {
    const one = call([ACME, GLOBEX]);
    const rows = [ACME, GLOBEX].map((row) => ({ seconds: 5, row }));
    const { candidates, values } = org(rows);
    const besides = (run: Partial<OtherRun>, ahead = 0) => {
      const beside = [{ ids: [], idsUntold: true as const, ...run }];
      return callRowsAmong([{ ...one, ahead, beside }], candidates, values, FIELDS, ENDED);
    };
    const since = { from: WENT + 120_000, to: WENT + 180_000 };

    expect(besides(since).ofCall.size).toBe(2);
    expect(besides(since).beside.size).toBe(0);
    // Dated by this machine's clock, two minutes ahead of the org's: it had begun.
    expect(besides(since, -120_000).ofCall.size).toBe(0);
    const meanwhile = { from: WENT, to: WENT + 60_000 };
    expect(besides({ ...meanwhile, objects: ['Case'] }).ofCall.size).toBe(2);
    expect(besides({ ...meanwhile, objects: ['Account'] }).ofCall.size).toBe(0);
  });

  it('are not told of two rows alike, nor of one two calls sent', () => {
    expect(
      told(
        [call([ACME, ACME, GLOBEX, INITECH])],
        [
          { seconds: 40, row: ACME },
          { seconds: 40, row: ACME },
          { seconds: 40, row: GLOBEX },
          { seconds: 40, row: INITECH },
        ],
      ),
    ).toEqual({ ofCall: [2, 3], alike: [0, 1] });
    expect(
      told(
        [call([ACME, GLOBEX]), call([ACME, INITECH], WENT + 60_000)],
        [
          { seconds: 40, row: ACME },
          { seconds: 40, row: GLOBEX },
        ],
      ),
    ).toEqual({ ofCall: [], alike: [0, 1] });
  });

  it('are those of each send of a call that went on with one more, a save each time', () => {
    const rows = [ACME, GLOBEX, INITECH, { Name: 'Hooli', Phone: '04' }];
    const at = (...seconds: number[]) => seconds.map((s, n) => ({ seconds: s, row: rows[n] }));
    const last = WENT + 480_000;
    const twice = { ...call(rows), sends: [WENT, last], ended: last + 600_000 };

    expect(told([twice], at(5, 5, 520, 520), twice.ended)).toEqual({
      ofCall: [0, 1, 2, 3],
      alike: [],
    });
    // Sent once, one of two groups is not the call's, and nothing says which.
    expect(told([{ ...twice, sends: undefined }], at(5, 5, 520, 520), twice.ended)).toEqual({
      ofCall: [],
      alike: [0, 1, 2, 3],
    });
    expect(told([twice], at(5, 5, 90, 90), twice.ended).ofCall).toEqual([]);
    // Killed in its third send, both groups made before it went.
    const thrice = { ...twice, sends: [WENT, WENT + 60_000, last] };
    expect(told([thrice], at(5, 5, 90, 90), thrice.ended).ofCall).toEqual([0, 1, 2, 3]);
  });

  it('are not told by a status or a tick alone, which many records share', () => {
    const rows = [{ Rating: 'Hot' }, { Rating: 'Cold' }];
    expect(fieldsToCompare([call(rows)], FIELDS)).toEqual([]);
    expect(
      told(
        [call(rows)],
        rows.map((row) => ({ seconds: 40, row })),
      ),
    ).toEqual({
      ofCall: [],
      alike: [],
    });
  });

  it('are not told by a field the org masks or fills itself', () => {
    expect(
      fieldsToCompare(
        [
          call([
            { ...ACME, Secret__c: 'x' },
            { ...GLOBEX, Code__c: 'y' },
            { Name: 'A', Gone__c: 'z' },
          ]),
        ],
        FIELDS,
      ),
    ).toEqual([]);
    expect(fieldsToCompare([call([{ name: 'Acme', RATING: 'Hot' }])], FIELDS)).toEqual([
      'Name',
      'Rating',
    ]);
  });

  it('are read by id, their fields and no other, once the call is over', async () => {
    const { candidates, values } = org([
      { seconds: 40, row: ACME },
      { seconds: 40, row: GLOBEX },
      { seconds: -60, row: INITECH },
    ]);
    const query = vi.fn(async (_soql: string) => ({
      totalSize: 2,
      done: true,
      records: candidates.slice(0, 2).map(({ id }) => ({ Id: id, ...values.get(id.slice(0, 15)) })),
    }));
    const described = { name: 'Account', label: 'Account', fields: FIELDS } as never;
    const running = await rowsOfCalls(
      { query },
      [call([ACME, GLOBEX])],
      described,
      candidates,
      ENDED - 1,
    );
    expect(running.ofCall.size).toBe(0);
    expect(query).not.toHaveBeenCalled();

    const over = await rowsOfCalls({ query }, [call([ACME, GLOBEX])], described, candidates, ENDED);
    expect([...over.ofCall]).toEqual(candidates.slice(0, 2).map(({ id }) => id));
    expect(query.mock.calls.map(([soql]) => soql)).toEqual([
      `SELECT Id, Name, Phone FROM Account WHERE Id IN ('${candidates[0].id}', '${candidates[1].id}')`,
    ]);

    query.mockRejectedValue(new Error('INVALID_FIELD'));
    const refused = await rowsOfCalls(
      { query },
      [call([ACME, GLOBEX])],
      described,
      candidates,
      ENDED,
    );
    expect(refused).toEqual({ ofCall: new Set(), alike: new Set(), beside: new Map() });
  });
});
