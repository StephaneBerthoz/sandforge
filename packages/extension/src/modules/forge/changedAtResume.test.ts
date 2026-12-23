import { describe, expect, it, vi } from 'vitest';
import {
  foundAtResumeLine,
  foundAtResumeOf,
  foundByObject,
  noteChangedAtResume,
  ownLaterWrites,
  type LaterPart,
  type ResumedJournal,
} from './changedAtResume';

const RUN_USER = '005000000000001AAA';
const COLLEAGUE = '005000000000002AAA';
const ORDER = '801000000000001AAA';
const OTHER_ORDER = '801000000000002AAA';
const ITEM = '802000000000001AAA';

const at = (time: string): string => `2026-12-22T${time}.000+0000`;
const ms = (time: string): number => Date.parse(at(time));

describe('what a part that takes a run up reads as it begins', () => {
  /** A journal whose earlier parts created orders and items, the last call sent at 10:00:00. */
  function journal(over: Partial<ResumedJournal> = {}): ResumedJournal & { lines: string[] } {
    const lines: string[] = [];
    return {
      createdBefore: new Set(['Order']),
      lastSentBefore: '2026-12-22T10:00:00.000Z',
      createdTarget: (id) => id === ORDER,
      foundAsItBegan: (line) => void lines.push(line),
      ...over,
      lines,
    };
  }
  const row = (Id: string, modified: string, by = COLLEAGUE, created = '09:59:00') => ({
    Id,
    CreatedDate: at(created),
    LastModifiedDate: at(modified),
    LastModifiedById: by,
  });

  it('keeps the records of the run changed since, not those of others nor those left as created', async () => {
    const queryRecords = vi.fn(async (_orgId: string, _soql: string) => [
      row(ORDER, '10:01:00'),
      row(OTHER_ORDER, '10:01:00'),
      row(ORDER, '09:59:00', RUN_USER),
    ]);
    const kept = journal();

    await noteChangedAtResume(kept, { queryRecords }, 'TGT', () => false);

    expect(queryRecords.mock.calls).toEqual([
      [
        'TGT',
        'SELECT Id, CreatedDate, LastModifiedDate, LastModifiedById FROM Order ' +
          'WHERE LastModifiedDate >= 2026-12-22T09:50:00.000Z ' +
          'ORDER BY LastModifiedDate DESC LIMIT 2000',
      ],
    ]);
    expect(kept.lines.map(foundAtResumeOf)).toEqual([
      {
        objectApiName: 'Order',
        from: '2026-12-22T09:50:00.000Z',
        changed: [{ id: ORDER, at: at('10:01:00'), by: COLLEAGUE }],
      },
    ]);
  });

  it('says from when it read them all, when the read takes no more', async () => {
    const rows = Array.from({ length: 2_000 }, (_, n) => row(ORDER, n < 1_999 ? '10:02' : '10:01'));
    for (const read of rows) read.LastModifiedDate = `${read.LastModifiedDate.slice(0, 16)}:00Z`;
    const kept = journal();

    await noteChangedAtResume(kept, { queryRecords: async () => rows }, 'TGT', () => false);

    expect(foundAtResumeOf(kept.lines[0])?.from).toBe('2026-12-22T10:01:00.000Z');
  });

  it('says nothing of an object the org refuses the read of, and stops asking an org out of reach', async () => {
    const names = ['A__c', 'B__c', 'C__c', 'D__c', 'E__c', 'F__c', 'G__c', 'H__c'];
    const queryRecords = vi.fn(async (_orgId: string, soql: string) => {
      if (soql.includes(' FROM Order ')) return [];
      throw new Error('No such column');
    });
    const one = journal({ createdBefore: new Set(['A__c', 'Order']) });
    await noteChangedAtResume(one, { queryRecords }, 'TGT', () => false);
    expect(one.lines.map((line) => foundAtResumeOf(line)?.objectApiName)).toEqual(['Order']);

    queryRecords.mockClear();
    const all = journal({ createdBefore: new Set(names) });
    await noteChangedAtResume(all, { queryRecords }, 'TGT', () => false);
    expect(all.lines).toEqual([]);
    expect(queryRecords.mock.calls.length).toBeLessThan(names.length);
  });

  it('asks nothing of a run no earlier part created a record of, nor once stopped', async () => {
    const queryRecords = vi.fn(async () => []);

    await noteChangedAtResume(
      journal({ createdBefore: new Set(), lastSentBefore: undefined }),
      { queryRecords },
      'TGT',
      () => false,
    );
    await noteChangedAtResume(journal(), { queryRecords }, 'TGT', () => true);

    expect(queryRecords).not.toHaveBeenCalled();
  });

  it('reads back no line but its own, whole', () => {
    const line = foundAtResumeLine({
      objectApiName: 'Order',
      from: '2026-12-22T09:50:00.000Z',
      changed: [{ id: ORDER, at: at('10:01:00'), by: COLLEAGUE }],
    });
    expect(foundAtResumeOf(line)?.changed).toHaveLength(1);
    expect(foundAtResumeOf(line.slice(0, -4))).toBeUndefined();
    expect(foundAtResumeOf('["g","Order","801000000000001AAA"]')).toBeUndefined();
    expect(foundAtResumeOf('["h","Order"]')).toBeUndefined();
  });
});

describe('the records of an earlier part a later one wrote to last', () => {
  /** A part that ran from `start` to `end`, having found what `changed` says as it began. */
  function part(
    start: string,
    end: string,
    over: { changed?: Array<[string, string, string]>; from?: string; wrote?: string[] } = {},
  ): LaterPart {
    return {
      start: ms(start),
      end: ms(end),
      wroteUntil: ms(end),
      wrote: new Set((over.wrote ?? []).map((id) => id.slice(0, 15))),
      found: foundByObject([
        {
          objectApiName: 'Order',
          from: at(over.from ?? '09:50:00'),
          changed: (over.changed ?? []).map(([id, time, by]) => ({ id, at: at(time), by })),
        },
      ]),
    };
  }

  /** The keys of the order found the run's own, last modified at `modified` by `by`, its item written at `item`. */
  async function own(
    later: LaterPart[],
    modified: string,
    { by = RUN_USER, item = modified, user = RUN_USER } = {},
  ): Promise<string[]> {
    const org = {
      describe: async () => ({
        childRelationships: [
          { childSObject: 'OrderItem', field: 'OrderId' },
          { childSObject: 'Note', field: 'ParentId' },
          { childSObject: 'OrderFeed', field: null },
        ],
      }),
      query: vi.fn(async (soql: string) => {
        const records = soql.includes(' FROM OrderItem ')
          ? [{ Id: ITEM, OrderId: ORDER, CreatedDate: at(item), SystemModstamp: at(item) }]
          : [{ Id: ORDER, LastModifiedById: by }];
        return { totalSize: records.length, records };
      }),
    };
    const found = await ownLaterWrites(
      org,
      'Order',
      [{ id: ORDER, modified: ms(modified), ownEnd: ms('10:00:05'), later }],
      {
        ...(user ? { user } : {}),
        objects: new Set(['Order', 'OrderItem']),
        has: (key) => key === ITEM.slice(0, 15),
      },
    );
    return [...found];
  }
  const KEPT: string[] = [];
  const TAKEN = [ORDER.slice(0, 15)];

  it('is one the org restamped as that part wrote under it, and nobody had changed', async () => {
    expect(await own([part('10:02:00', '10:03:00')], '10:02:30')).toEqual(TAKEN);
  });

  it('is none someone else modified last, or whose run kept no user', async () => {
    const later = [part('10:02:00', '10:03:00')];
    expect(await own(later, '10:02:30', { by: COLLEAGUE })).toEqual(KEPT);
    expect(await own(later, '10:02:30', { user: '' })).toEqual(KEPT);
  });

  it('is none modified minutes after the last record written under it, or before the part began', async () => {
    const later = [part('10:02:00', '10:30:00')];
    expect(await own(later, '10:20:00', { item: '10:02:30' })).toEqual(KEPT);
    expect(await own(later, '10:01:00', { item: '10:01:00' })).toEqual(KEPT);
  });

  it('is none the part found changed, even one its journal says it wrote to', async () => {
    const changed: Array<[string, string, string]> = [[ORDER, '10:01:00', RUN_USER]];
    expect(await own([part('10:02:00', '10:03:00', { changed })], '10:02:30')).toEqual(KEPT);
    expect(
      await own([part('10:02:00', '10:03:00', { changed, wrote: [ORDER] })], '10:02:30'),
    ).toEqual(KEPT);
  });

  it('is one the cut part itself had modified last, as the next one found it', async () => {
    const changed: Array<[string, string, string]> = [[ORDER, '10:00:04', RUN_USER]];
    expect(await own([part('10:02:00', '10:03:00', { changed })], '10:02:30')).toEqual(TAKEN);
  });

  it('is none when what the part read does not go back to the end of the one before it', async () => {
    const short = { from: '10:01:00' };
    expect(await own([part('10:02:00', '10:03:00', short)], '10:02:30')).toEqual(KEPT);
    // Its journal saying it wrote to the record, nothing more is asked, as before.
    expect(
      await own([part('10:02:00', '10:03:00', { ...short, wrote: [ORDER] })], '10:02:30'),
    ).toEqual(TAKEN);
  });

  it('is one two parts restamped in turn, unless a person changed it between them', async () => {
    const second = part('10:02:00', '10:03:00');
    const third = (time: string, by: string) =>
      part('10:10:00', '10:11:00', { from: '09:53:00', changed: [[ORDER, time, by]] });
    expect(await own([second, third('10:02:30', RUN_USER)], '10:10:30')).toEqual(TAKEN);
    expect(await own([second, third('10:02:30', COLLEAGUE)], '10:10:30')).toEqual(KEPT);
    expect(await own([second, third('10:05:00', RUN_USER)], '10:10:30')).toEqual(KEPT);
  });
});
