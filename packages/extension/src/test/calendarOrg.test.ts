import { describe, expect, it } from 'vitest';
import {
  CALENDAR,
  CalendarTarget,
  anEventThatInvites,
  everySeries,
  readCalendar,
} from './calendarOrg.js';

/** A row as an insert sends it: without its id and what no insert sets. */
const asSent = (row: Record<string, unknown>): Record<string, unknown> => {
  const { Id, IsChild, IsGroupEvent, RecurrenceActivityId, IsRecurrence2, ...sent } = row;
  void [Id, IsChild, IsGroupEvent, RecurrenceActivityId, IsRecurrence2];
  return sent;
};

describe('a target that takes a calendar as Salesforce does', () => {
  it('makes a copy of an event for each user it invites, and none for a contact', () => {
    const source = anEventThatInvites();
    const target = new CalendarTarget();
    const [event] = target.insert('Event', [asSent(source['Event'][0])]);

    target.insert(
      'EventRelation',
      source['EventRelation'].map((row) => ({ ...asSent(row), EventId: event.id })),
    );

    expect(target.called('Event', 'Visit')).toHaveLength(1);
    expect(target.copies().map((row) => row['OwnerId'])).toEqual([CALENDAR.ada, CALENDAR.ben]);
  });

  it('refuses a row sent as a copy', () => {
    const [answer] = new CalendarTarget().insert('Event', [{ Subject: 'Visit', IsChild: true }]);

    expect(answer.success).toBe(false);
    expect(answer.errors[0]).toContain('IsChild');
  });

  it('refuses a relation of a copy', () => {
    const target = new CalendarTarget();
    const [event] = target.insert('Event', [{ Subject: 'Visit' }]);
    target.insert('EventRelation', [{ EventId: event.id, RelationId: CALENDAR.ada }]);

    const [answer] = target.insert('EventRelation', [
      { EventId: target.copies()[0]['Id'], RelationId: CALENDAR.ben },
    ]);

    expect(answer.success).toBe(false);
  });

  it('refuses a relation that names no event, or nobody', () => {
    const target = new CalendarTarget();
    const [event] = target.insert('Event', [{ Subject: 'Visit' }]);

    const answers = target.insert('EventRelation', [
      { EventId: event.id, IsInvitee: true },
      { RelationId: CALENDAR.ada },
      { EventId: event.id, RelationId: null },
    ]);

    expect(answers.map(({ errors }) => errors)).toEqual([
      ['REQUIRED_FIELD_MISSING: Required fields are missing: [RelationId]'],
      ['REQUIRED_FIELD_MISSING: Required fields are missing: [EventId]'],
      ['REQUIRED_FIELD_MISSING: Required fields are missing: [RelationId]'],
    ]);
    expect(target.tables['EventRelation']).toEqual([]);
  });

  it('makes every occurrence of a series it is sent, and a whole series from each pattern', () => {
    const source = everySeries();
    const target = new CalendarTarget();

    target.insert('Event', source['Event'].map(asSent));
    target.insert('Task', source['Task'].map(asSent));

    // The series, its three occurrences made, and the three sent.
    expect(target.called('Event', 'Classic')).toHaveLength(7);
    expect(target.called('Task', 'Call')).toHaveLength(7);
    // Three events, three series of three.
    expect(target.called('Event', 'Lightning')).toHaveLength(9);
  });

  it('answers a statement with the rows it selects', () => {
    expect(
      readCalendar(anEventThatInvites(), 'SELECT Id FROM Event WHERE IsChild = true'),
    ).toHaveLength(2);
  });
});
