import { describe, expect, it, vi } from 'vitest';
import {
  COPIES_FOR_INVITEES,
  calendarRowNotSent,
  calendarRowsNotSent,
  calendarRowsSent,
  copiesInWords,
  invitesNobody,
  isCopyForAnInvitee,
  relationsOfNoSeries,
  repeatedAs,
  rowsSent,
  seriesInWords,
  tiesToASeries,
  withoutItsSeries,
} from './calendarRows.js';

const ALL = (): boolean => true;

describe('calendarRowsSent', () => {
  it('holds a read of events to those that are neither a copy nor a series', () => {
    expect(calendarRowsSent('Event', ALL)).toEqual(['IsChild = false', 'IsRecurrence = false']);
    expect(calendarRowsSent('Task', ALL)).toEqual(['IsRecurrence = false']);
    expect(calendarRowsSent('Account', ALL)).toEqual([]);
  });

  it('names no field the org does not list, which it would refuse the statement for', () => {
    expect(calendarRowsSent('Event', (field) => field === 'IsChild')).toEqual(['IsChild = false']);
  });
});

describe('calendarRowsNotSent', () => {
  it('counts the copies and the series of events apart', async () => {
    const count = vi.fn(async (condition: string) => (condition.includes('IsChild') ? 4 : 2));

    expect(await calendarRowsNotSent('Event', 100, count)).toEqual({ eventCopies: 4, series: 2 });
    expect(count.mock.calls).toEqual([['IsChild = true'], ['IsRecurrence = true']]);
  });

  it('counts the relations of a series, which go with it', async () => {
    const count = vi.fn(async () => 3);

    expect(await calendarRowsNotSent('EventRelation', 100, count)).toEqual({ series: 3 });
    expect(count).toHaveBeenCalledWith('Event.IsRecurrence = true');
  });

  it('counts no more than the run reads', async () => {
    expect(await calendarRowsNotSent('Event', 5, async () => 4)).toEqual({
      eventCopies: 4,
      series: 1,
    });
    expect(await calendarRowsNotSent('Event', 0, async () => 4)).toEqual({});
  });

  it('counts none where the org gives no count, and asks nothing of another object', async () => {
    const count = vi.fn(async () => undefined);

    expect(await calendarRowsNotSent('Task', 5, count)).toEqual({});
    count.mockClear();
    expect(await calendarRowsNotSent('Account', 5, count)).toEqual({});
    expect(count).not.toHaveBeenCalled();
  });
});

describe('rowsSent', () => {
  const read = { read: 10, writtenBefore: 0, linkedToTarget: 0 };

  it('counts out of the rows read those no run writes, and says each kind there is', async () => {
    const count = async (condition: string) => (condition.includes('IsChild') ? 4 : 2);

    expect(await rowsSent('Event', { ...read, writtenBefore: 3 }, count)).toEqual({
      rows: 1,
      leftOut: { writtenBefore: 3, eventCopies: 4, series: 2 },
    });
    expect(await rowsSent('Pricebook2', { ...read, linkedToTarget: 1 }, count)).toEqual({
      rows: 9,
      leftOut: { linkedToTarget: 1 },
    });
  });

  it('says why no user is invited beside the copies it counts out, and beside nothing else', async () => {
    const count = async (condition: string) => (condition.includes('IsChild') ? 4 : 0);
    const of = { ...read, by: { invitesNobody: 'relations' as const } };

    expect((await rowsSent('Event', of, count)).leftOut).toEqual({
      eventCopies: 4,
      invitesNobody: 'relations',
    });
    expect(await rowsSent('Event', of, async () => 0)).toEqual({ rows: 10 });
  });

  it('counts out of a table read in part those it surely reads, never fewer rows than it writes', async () => {
    const count = async (condition: string) => (condition.includes('IsChild') ? 7 : 2);

    // Ten rows read of fifteen: of the seven copies, five may be past them, and both series.
    expect(await rowsSent('Event', { ...read, unread: 5 }, count)).toEqual({
      rows: 8,
      leftOut: { eventCopies: 2 },
    });
    expect(await rowsSent('Event', { ...read, unread: 90 }, count)).toEqual({ rows: 10 });
  });

  it('says nothing left out of a table whose every row goes', async () => {
    expect(await rowsSent('Event', read, async () => 0)).toEqual({ rows: 10 });
    expect(await rowsSent('Account', read, async () => 5)).toEqual({ rows: 10 });
  });
});

describe('calendarRowNotSent', () => {
  it('tells the copy of an event from its series, and both from an event', () => {
    expect(calendarRowNotSent('Event', { IsChild: true })).toBe(COPIES_FOR_INVITEES);
    expect(calendarRowNotSent('Event', { IsChild: false, IsRecurrence: true })?.noun).toBe(
      'series',
    );
    expect(calendarRowNotSent('Task', { IsRecurrence: true })?.noun).toBe('series');
    expect(calendarRowNotSent('Event', { IsChild: false, IsRecurrence: false })).toBeUndefined();
  });

  it('takes a row read without the flags for one that is sent, and no other object for a calendar', () => {
    expect(calendarRowNotSent('Event', { Subject: 'Visit' })).toBeUndefined();
    expect(calendarRowNotSent('Account', { IsChild: true })).toBeUndefined();
    expect(isCopyForAnInvitee('Account', { IsChild: true })).toBe(false);
  });
});

describe('what becomes of the copies left out', () => {
  it('has them made when the run writes the relations of the users invited, and says why it does not', () => {
    expect(invitesNobody({ relations: true, users: true })).toBeUndefined();
    expect(invitesNobody({ relations: true, users: false })).toBe('owners');
    expect(invitesNobody({ relations: false, users: true })).toBe('relations');
    expect(invitesNobody({ relations: false, users: false })).toBe('ownersAndRelations');
  });

  it('names a way out for each reason, and none where the platform makes them', () => {
    expect(copiesInWords()).toBe('the platform makes one for each user invited in the target');
    expect(copiesInWords('owners')).toMatch(/writes as\. .*--owners same.*--owner-map/);
    expect(copiesInWords('relations')).toMatch(/not take EventRelation\. .*add EventRelation/);
    expect(copiesInWords('ownersAndRelations')).toMatch(/add EventRelation .*--owners same/);
    expect(copiesInWords('never')).toMatch(/copies none\. Invite them there/);
  });
});

describe('relationsOfNoSeries', () => {
  it('holds the relations of events and of tasks to those of no series, by their own path', () => {
    expect(relationsOfNoSeries('EventRelation')).toBe('Event.IsRecurrence = false');
    expect(relationsOfNoSeries('TaskRelation')).toBe('Task.IsRecurrence = false');
  });

  it('holds no other object, the events and the tasks themselves among them', () => {
    expect(relationsOfNoSeries('Event')).toBeUndefined();
    expect(relationsOfNoSeries('AccountContactRelation')).toBeUndefined();
  });
});

describe('withoutItsSeries', () => {
  it('takes the pattern off an event, which would make its whole series, and leaves the row read', () => {
    const read = { Id: '1', Subject: 'Visit', Recurrence2PatternText: 'RRULE:FREQ=DAILY;COUNT=3' };

    expect(withoutItsSeries('Event', read)).toEqual({ Id: '1', Subject: 'Visit' });
    expect(read).toHaveProperty('Recurrence2PatternText');
  });

  it('gives back the same row when it is tied to no series', () => {
    const row = { Id: '1', Recurrence2PatternText: 'kept' };

    expect(withoutItsSeries('Task', row)).toBe(row);
    expect(withoutItsSeries('Event', { Id: '1' })).toEqual({ Id: '1' });
  });
});

describe('the words of a series', () => {
  it('says why one is left out, and several', () => {
    expect(repeatedAs(1, 'an event of its own')).toBe(
      'the platform would make its occurrences a second time, and each one read is written as an event of its own',
    );
    expect(repeatedAs(2, 'a task of its own')).toContain('make their occurrences');
  });

  it('says what a relation of one is', () => {
    expect(seriesInWords('Event')).toContain('each one it reads as an event of its own');
    expect(seriesInWords('EventRelation')).toBe(
      'which name a series the run does not write, its occurrences being written on their own',
    );
  });

  it('tells the fields that tie an event to its series', () => {
    expect(tiesToASeries('Event', 'Recurrence2PatternText')).toBe(true);
    expect(tiesToASeries('Event', 'Subject')).toBe(false);
    expect(tiesToASeries('Task', 'Recurrence2PatternText')).toBe(false);
  });
});
