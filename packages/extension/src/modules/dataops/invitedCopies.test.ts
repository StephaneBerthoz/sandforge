import { describe, expect, it, vi } from 'vitest';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import {
  CopiesLeftToTheirEvent,
  apartWords,
  copiesNotWritten,
  copyFlagRead,
  countedApart,
  eventsThemselves,
  followsItsEvent,
  withoutCopies,
} from './invitedCopies.js';

/** An org that counts `copies` events' copies and `archived` rows, or refuses the count of a copy. */
function counting(copies: number | Error, archived = 0) {
  const query = vi.fn(async (soql: string, _options?: unknown) => {
    if (!soql.includes('IsChild = true')) return { totalSize: archived };
    if (copies instanceof Error) throw copies;
    return { totalSize: copies };
  });
  return { query, queryMore: vi.fn() } as unknown as PagedReads & { query: typeof query };
}

describe('followsItsEvent', () => {
  it('tells the copy of an event, however the object is written, and no other row', () => {
    expect(followsItsEvent('Event', { IsChild: true })).toBe(true);
    expect(followsItsEvent('event', { IsChild: true })).toBe(true);
    expect(followsItsEvent('Event', { IsChild: false })).toBe(false);
    expect(followsItsEvent('Event', { Subject: 'Visit' })).toBe(false);
    expect(followsItsEvent('Task', { IsChild: true })).toBe(false);
  });
});

describe('what a masking reads of an event', () => {
  it('adds the flag of its copies to the fields it masks, where it masks any', () => {
    expect(copyFlagRead('Event', ['Subject'])).toEqual(['IsChild']);
    expect(copyFlagRead('Event', [])).toEqual([]);
    expect(copyFlagRead('Contact', ['Email'])).toEqual([]);
  });

  it('holds a preview to the events themselves, beside the filter it was given', () => {
    expect(eventsThemselves('Event', undefined)).toBe('IsChild = false');
    expect(eventsThemselves('Event', "Subject = 'a' OR Subject = 'b'")).toBe(
      "(Subject = 'a' OR Subject = 'b') AND IsChild = false",
    );
    expect(eventsThemselves('Task', undefined)).toBeUndefined();
  });
});

describe('countedApart', () => {
  it('counts the copies of an event under the filter of the run, among the archived rows too', async () => {
    const conn = counting(2, 5);

    expect(await countedApart(conn, 'Event', "Subject = 'Visit'")).toEqual({
      archived: 5,
      copies: 2,
      copiesUnderFilter: true,
    });
    expect(conn.query).toHaveBeenLastCalledWith(
      "SELECT COUNT() FROM Event WHERE (Subject = 'Visit') AND IsDeleted = false AND IsChild = true",
      { scanAll: true },
    );
  });

  it('says it has no count when the org gives none, and asks nothing of an object with no copy', async () => {
    expect(await countedApart(counting(new Error('QUERY_TIMEOUT')), 'Event')).toMatchObject({
      copies: null,
    });
    expect(await countedApart(counting(3), 'Task')).toEqual({ archived: 0 });

    const conn = counting(3);
    expect(await countedApart(conn, 'Contact')).toEqual({});
    expect(conn.query).not.toHaveBeenCalled();
  });
});

describe('apartWords', () => {
  it('says the archived rows, then the copies, and nothing when there is neither', () => {
    expect(apartWords({ archived: 5, copies: 2 })).toBe(
      '5 of them archived by the org, which a run masks too, ' +
        "2 of them copies of events in invitees' calendars, which a run does not write: " +
        'Salesforce writes them with the event',
    );
    expect(apartWords({ copies: 1 })).toBe(
      "1 of them copy of an event in an invitee's calendar, which a run does not write: " +
        'Salesforce writes it with the event',
    );
    expect(apartWords({ copies: null })).toContain('which it would not count');
    expect(apartWords({ archived: 0, copies: 0 })).toBeUndefined();
    expect(apartWords({})).toBeUndefined();
  });
});

describe('what a dry run says of the copies under a filter', () => {
  it('says what a copy keeps when the filter leaves its event out, and what masks it', () => {
    expect(apartWords({ copies: 2, copiesUnderFilter: true })).toBe(
      "2 of them copies of events in invitees' calendars, which a run does not write: Salesforce " +
        'writes them with the event, and one whose event the filter leaves out keeps what it ' +
        'holds: mask the event itself, or widen the filter',
    );
  });

  it('says it of a count the org would not give too, and of no other', async () => {
    const refused = counting(new Error('QUERY_TIMEOUT'));
    expect(await countedApart(refused, 'Event', "Subject = 'a'")).toMatchObject({
      copies: null,
      copiesUnderFilter: true,
    });
    expect(apartWords({ copies: null, copiesUnderFilter: true })).toContain('widen the filter');
    expect(await countedApart(counting(0), 'Event', "Subject = 'a'")).toEqual({
      archived: 0,
      copies: 0,
    });
    expect(await countedApart(counting(3), 'Event')).toEqual({ archived: 0, copies: 3 });
  });
});

describe('withoutCopies', () => {
  it('gives the events of each batch, every row of another object, and no batch left empty', async () => {
    async function* kept() {
      yield [
        { Id: 'e1', IsChild: false },
        { Id: 'c1', IsChild: true },
      ];
      yield [{ Id: 'c2', IsChild: true }];
      yield [{ Id: 'e2', IsChild: false }];
    }
    const given = async (object: string): Promise<unknown[][]> => {
      const batches: unknown[][] = [];
      for await (const batch of withoutCopies(object, kept())) batches.push(batch.map((r) => r.Id));
      return batches;
    };

    expect(await given('Event')).toEqual([['e1'], ['e2']]);
    expect(await given('Task')).toEqual([['e1', 'c1'], ['c2'], ['e2']]);
  });
});

describe('CopiesLeftToTheirEvent', () => {
  it('takes the copies out of each batch and says how many there were', () => {
    const left = new CopiesLeftToTheirEvent();
    const event = { Id: '1', IsChild: false };

    expect(left.sentence()).toBe('');
    expect(left.among('Event', [event, { Id: '2', IsChild: true }])).toEqual([event]);
    expect(left.among('Event', [{ Id: '3', IsChild: true }])).toEqual([]);
    expect(left.among('Contact', [{ Id: '4', IsChild: true }])).toHaveLength(1);
    expect(left.sentence()).toBe(`; ${copiesNotWritten(2)}`);
  });

  it('says one as one', () => {
    expect(copiesNotWritten(1)).toBe(
      "1 copy of an event in an invitee's calendar was not written: Salesforce writes it with the event",
    );
  });
});
