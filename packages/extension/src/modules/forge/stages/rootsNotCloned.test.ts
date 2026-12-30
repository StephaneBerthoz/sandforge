import { describe, expect, it } from 'vitest';
import { asId18 } from '../../../core/common/salesforceId.js';
import { noClonableRootStop, rootsNotCloned, type RootNotCloned } from './rootsNotCloned.js';

const EVENT = '00U000000000001AAA';
const COPY = asId18('00U000000000002');
const SERIES = '00U000000000003AAA';

const row = (Id: string, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  Id,
  IsChild: false,
  IsRecurrence: false,
  ...more,
});
const ROWS = [row(EVENT), row(COPY, { IsChild: true }), row(SERIES, { IsRecurrence: true })];

describe('rootsNotCloned', () => {
  it('names the roots no run writes, and which each is', () => {
    expect(rootsNotCloned('Event', ROWS, [EVENT, COPY, SERIES])).toEqual([
      { id: COPY, why: 'copy' },
      { id: SERIES, why: 'series' },
    ]);
    // A task is nobody's copy, and may be a series.
    expect(rootsNotCloned('Task', ROWS, [COPY, SERIES])).toEqual([{ id: SERIES, why: 'series' }]);
    expect(rootsNotCloned('Case', ROWS, [EVENT, COPY, SERIES])).toEqual([]);
  });

  it('names the rows Salesforce writes itself, of any object, and none it takes from a run', () => {
    const post = { Id: EVENT, Type: 'TextPost' };
    expect(
      rootsNotCloned('FeedItem', [post, { Id: COPY, Type: 'TrackedChange' }], [EVENT, COPY]),
    ).toEqual([{ id: COPY, why: 'platform' }]);
    expect(
      rootsNotCloned(
        'TaskRelation',
        [
          { Id: EVENT, IsWhat: false },
          { Id: COPY, IsWhat: true },
        ],
        [EVENT, COPY],
      ),
    ).toEqual([{ id: COPY, why: 'platform' }]);
  });

  it('names none that is no root, and one given by its 15 characters', () => {
    expect(rootsNotCloned('Event', ROWS, [EVENT])).toEqual([]);
    expect(rootsNotCloned('Event', ROWS, [COPY.slice(0, 15)])).toEqual([{ id: COPY, why: 'copy' }]);
  });
});

describe('noClonableRootStop', () => {
  const copy: RootNotCloned = { id: COPY, why: 'copy' };
  const series: RootNotCloned = { id: SERIES, why: 'series' };
  const tracked: RootNotCloned = { id: COPY, why: 'platform' };

  it.each<
    [string, string, RootNotCloned[], number, string, 'copy' | 'series' | 'platform' | 'both']
  >([
    [
      'one copy',
      'Event',
      [copy],
      0,
      "The Event record to clone is a copy in an invitee's calendar, which no run writes: there is " +
        'nothing to clone. Start from the event itself: the row of the same subject and start ' +
        'with IsChild = false. Nothing was written.',
      'copy',
    ],
    [
      'copies, others gone from the source',
      'Event',
      [copy, copy],
      1,
      "The source gave 2 of the 3 Event records to clone, and they are copies in invitees' " +
        'calendars, which no run writes: there is nothing to clone. Start from the events ' +
        'themselves: the rows of the same subject and start with IsChild = false. Nothing was ' +
        'written.',
      'copy',
    ],
    [
      'the row of a series',
      'Task',
      [series],
      0,
      'The Task record to clone is the row of a whole series, which no run writes: there is ' +
        'nothing to clone. Start from the occurrences of the series: the rows whose ' +
        'RecurrenceActivityId names it. Nothing was written.',
      'series',
    ],
    [
      'some of each',
      'Event',
      [copy, copy, series],
      0,
      "The 3 Event records to clone are copies in invitees' calendars and the row of a whole " +
        'series, which no run writes: there is nothing to clone. Start from the events ' +
        'themselves: the rows of the same subject and start with IsChild = false; and from the ' +
        'occurrences of the series: the rows whose RecurrenceActivityId names it. Nothing was written.',
      'both',
    ],
    [
      'a tracked change',
      'FeedItem',
      [tracked],
      0,
      'The FeedItem record to clone is a record Salesforce writes itself, which no run writes: ' +
        'there is nothing to clone. Start from the record it goes with: the one a tracked change ' +
        'is on, or the task, the event or the email of a relation. Nothing was written.',
      'platform',
    ],
  ])(
    'says %s, what to start from, and that nothing was written',
    (_, object, roots, unread, message, notCloned) => {
      expect(noClonableRootStop(object, roots, unread)).toEqual({
        code: 'NO_ROOTS',
        message,
        roots: { objectApiName: object, notCloned },
      });
    },
  );
});
