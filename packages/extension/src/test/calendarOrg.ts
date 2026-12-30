/**
 * A calendar as Salesforce holds one, and a target that takes events and tasks
 * as Salesforce does.
 *
 * An event that invites users is one row, and one more in the calendar of each
 * user invited, `IsChild`, which the org makes as it takes the relation of the
 * user and which no insert sets. A series made in Salesforce Classic, or of
 * tasks, is a row of its own, `IsRecurrence`: inserted, it makes every
 * occurrence. An event with a pattern of Lightning Experience
 * (`Recurrence2PatternText`) makes its whole series. What the real org's
 * describes refuse of a read or a write, it refuses (`realDescribes.ts`).
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { FieldInfo } from '../modules/forge/ForgeExecutor.js';
import { parseSoql, selectFrom } from './memorySoql.js';
import { writeAsTheOrg } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';

/** How the refusals of the real org's describes name this org. */
const ASKED_BY = { fake: 'calendar' };

export type CalendarRow = Record<string, unknown>;

/** What an insert answers of a row. */
export interface InsertedRow {
  id: string;
  success: boolean;
  errors: string[];
}

export const CALENDAR = {
  account: '001000000000001AAA',
  /** The contact the event is with. */
  who: '003000000000001AAA',
  /** Another contact it invites. */
  second: '003000000000002AAA',
  /** The users it invites, whom both orgs hold. */
  ada: '005000000000001AAA',
  ben: '005000000000002AAA',
  /** Whose the event is, and who writes to the target. */
  owner: '005000000000009AAA',
  event: '00U000000000001AAA',
} as const;

const field = (name: string, type: string, more: Partial<FieldInfo> = {}): FieldInfo => ({
  name,
  type,
  queryable: true,
  createable: true,
  updateable: true,
  isReference: false,
  nillable: true,
  ...more,
});
const lookup = (name: string, referenceTo: string[], more: Partial<FieldInfo> = {}): FieldInfo =>
  field(name, 'reference', { isReference: true, referenceTo, ...more });
const READ_ONLY = { createable: false, updateable: false } as const;
const SET_ONCE = { updateable: false } as const;

/** The fields of a calendar's objects a copy meets, as an org describes them. */
export const CALENDAR_FIELDS: Readonly<Record<string, FieldInfo[]>> = {
  Account: [field('Id', 'id', READ_ONLY), field('Name', 'string')],
  Contact: [
    field('Id', 'id', READ_ONLY),
    field('LastName', 'string'),
    lookup('AccountId', ['Account']),
  ],
  Event: [
    field('Id', 'id', READ_ONLY),
    field('Subject', 'string'),
    field('StartDateTime', 'datetime'),
    field('DurationInMinutes', 'int'),
    lookup('WhatId', ['Account']),
    lookup('WhoId', ['Contact']),
    lookup('OwnerId', ['User'], { nillable: false, defaultedOnCreate: true }),
    field('IsChild', 'boolean', READ_ONLY),
    field('IsGroupEvent', 'boolean', READ_ONLY),
    field('IsRecurrence', 'boolean', SET_ONCE),
    lookup('RecurrenceActivityId', ['Event'], READ_ONLY),
    field('RecurrenceType', 'picklist'),
    field('RecurrenceInterval', 'int'),
    field('RecurrenceStartDateTime', 'datetime'),
    field('RecurrenceEndDateOnly', 'date'),
    field('IsRecurrence2', 'boolean', READ_ONLY),
    field('Recurrence2PatternText', 'textarea', SET_ONCE),
    field('IsRecurrence2Exception', 'boolean'),
  ],
  Task: [
    field('Id', 'id', READ_ONLY),
    field('Subject', 'string'),
    field('ActivityDate', 'date'),
    field('Status', 'picklist'),
    lookup('WhatId', ['Account']),
    field('IsRecurrence', 'boolean', SET_ONCE),
    lookup('RecurrenceActivityId', ['Task'], READ_ONLY),
    field('RecurrenceType', 'picklist'),
    field('RecurrenceInterval', 'int'),
    field('RecurrenceStartDateOnly', 'date'),
    field('RecurrenceEndDateOnly', 'date'),
  ],
  EventRelation: [
    field('Id', 'id', READ_ONLY),
    lookup('EventId', ['Event'], { nillable: false, updateable: false }),
    lookup('RelationId', ['Calendar', 'Contact', 'Lead', 'User'], {
      nillable: false,
      updateable: false,
    }),
    field('IsParent', 'boolean'),
    field('IsInvitee', 'boolean'),
    field('IsWhat', 'boolean'),
    field('Status', 'picklist'),
  ],
};

/** The account the events and tasks are on, and its two contacts. */
function people(): Record<string, CalendarRow[]> {
  const { account, who, second } = CALENDAR;
  return {
    Account: [{ Id: account, Name: 'Customer' }],
    Contact: [
      { Id: who, LastName: 'Who', AccountId: account },
      { Id: second, LastName: 'Second', AccountId: account },
    ],
    Event: [],
    Task: [],
    EventRelation: [],
  };
}

const anEvent = (Id: string, more: CalendarRow): CalendarRow => ({
  Id,
  Subject: 'Visit',
  StartDateTime: '2026-03-02T09:00:00.000+0000',
  DurationInMinutes: 60,
  WhatId: CALENDAR.account,
  WhoId: null,
  OwnerId: CALENDAR.owner,
  IsChild: false,
  IsGroupEvent: false,
  IsRecurrence: false,
  RecurrenceActivityId: null,
  IsRecurrence2: false,
  Recurrence2PatternText: null,
  IsRecurrence2Exception: false,
  ...more,
});

/**
 * One event on the account, with a contact, that invites another contact and
 * two users: three rows of Event, two of them the copies in the calendars of
 * the users.
 */
export function anEventThatInvites(): Record<string, CalendarRow[]> {
  const { who, second, ada, ben, event } = CALENDAR;
  const rows = people();
  rows['Event'] = [
    anEvent(event, { WhoId: who, IsGroupEvent: true }),
    ...[ada, ben].map((OwnerId, i) =>
      anEvent(`00U00000000001${i}AAA`, { WhoId: who, OwnerId, IsGroupEvent: true, IsChild: true }),
    ),
  ];
  rows['EventRelation'] = [second, ada, ben].map((RelationId, i) => ({
    Id: `0RE00000000000${i + 1}AAA`,
    EventId: event,
    RelationId,
    IsParent: false,
    IsInvitee: true,
    IsWhat: false,
    Status: 'New',
  }));
  return rows;
}

const DAYS = ['2026-03-02', '2026-03-03', '2026-03-04'];
const PATTERN = 'RRULE:FREQ=DAILY;INTERVAL=1;COUNT=3';

/**
 * Three days' events three times over: a series made in Salesforce Classic,
 * its row and the row of each occurrence, the first of which invites the
 * second contact, as the series does; one of tasks; and one of events made in
 * Lightning Experience, whose events each hold its pattern.
 */
export function everySeries(): Record<string, CalendarRow[]> {
  const rows = people();
  const { account, second } = CALENDAR;
  const daily = {
    IsRecurrence: true,
    RecurrenceType: 'RecursDaily',
    RecurrenceInterval: 1,
    RecurrenceEndDateOnly: DAYS.at(-1),
  };
  const at = (day: string): string => `${day}T09:00:00.000+0000`;
  rows['Event'] = [
    anEvent('00U000000000100AAA', {
      Subject: 'Classic',
      ...daily,
      RecurrenceStartDateTime: at(DAYS[0]),
    }),
    ...DAYS.map((day, i) =>
      anEvent(`00U00000000010${i + 1}AAA`, {
        Subject: 'Classic',
        StartDateTime: at(day),
        RecurrenceActivityId: '00U000000000100AAA',
      }),
    ),
    ...DAYS.map((day, i) =>
      anEvent(`00U00000000020${i + 1}AAA`, {
        Subject: 'Lightning',
        StartDateTime: at(day),
        IsRecurrence2: true,
        Recurrence2PatternText: PATTERN,
        IsRecurrence2Exception: i === 2,
      }),
    ),
  ];
  const aTask = (Id: string, more: CalendarRow): CalendarRow => ({
    Id,
    Subject: 'Call',
    ActivityDate: null,
    Status: 'Not Started',
    WhatId: account,
    IsRecurrence: false,
    RecurrenceActivityId: null,
    ...more,
  });
  rows['Task'] = [
    aTask('00T000000000100AAA', { ...daily, RecurrenceStartDateOnly: DAYS[0] }),
    ...DAYS.map((ActivityDate, i) =>
      aTask(`00T00000000010${i + 1}AAA`, {
        ActivityDate,
        Status: i === 0 ? 'Completed' : 'Not Started',
        RecurrenceActivityId: '00T000000000100AAA',
      }),
    ),
  ];
  rows['EventRelation'] = ['00U000000000100AAA', '00U000000000101AAA'].map((EventId, i) => ({
    Id: `0RE00000000010${i}AAA`,
    EventId,
    RelationId: second,
    IsParent: false,
    IsInvitee: true,
    IsWhat: false,
    Status: 'New',
  }));
  return rows;
}

/** The rows of `tables` a statement selects, or how many of them when it counts. */
export function readCalendar(
  tables: Readonly<Record<string, CalendarRow[]>>,
  soql: string,
): CalendarRow[] {
  const refused = readAsTheOrg(soql, {}, ASKED_BY);
  if (refused) throw refused;
  // A condition on the event or the task a relation is of: read as a field of
  // the relation's own, which the statements parsed here hold alone.
  const statement = parseSoql(soql.replaceAll(OF_ITS_ACTIVITY, OF_A_SERIES));
  const rows = (tables[statement.object] ?? []).map((row) => ({
    ...row,
    ...(soql.search(OF_ITS_ACTIVITY) < 0
      ? {}
      : { [OF_A_SERIES]: isOfASeries(tables, statement.object, row) }),
  }));
  return selectFrom(rows, statement).map((row) => ({ ...row }));
}

/** Whether the event or the task a relation names is the row of a series. */
function isOfASeries(
  tables: Readonly<Record<string, CalendarRow[]>>,
  relation: string,
  row: CalendarRow,
): boolean {
  const activity = relation.replace(/Relation$/, '');
  return (tables[activity] ?? []).some(
    ({ Id, IsRecurrence }) => Id === row[`${activity}Id`] && IsRecurrence === true,
  );
}

const OF_ITS_ACTIVITY = /\b(?:Event|Task)\.IsRecurrence\b/g;
const OF_A_SERIES = 'OfASeries';

const PREFIXES: Readonly<Record<string, string>> = {
  Account: '001',
  Contact: '003',
  Event: '00U',
  Task: '00T',
  EventRelation: '0RE',
};

/** How many days a daily series goes over, its first and its last included. */
function daysOf(row: CalendarRow): number {
  const from = String(row['RecurrenceStartDateTime'] ?? row['RecurrenceStartDateOnly']);
  const to = String(row['RecurrenceEndDateOnly']);
  return Math.round((Date.parse(to) - Date.parse(from.slice(0, 10))) / 86_400_000) + 1;
}

/** A target org that takes events, tasks and invitees as Salesforce does. */
export class CalendarTarget {
  /** What it holds, by object. */
  readonly tables: Record<string, CalendarRow[]> = {
    Event: [],
    Task: [],
    EventRelation: [],
    User: [CALENDAR.ada, CALENDAR.ben, CALENDAR.owner].map((Id) => ({
      Id,
      Username: `${Id}@example.com`,
      IsActive: true,
      UserType: 'Standard',
    })),
  };
  /** What each object was sent, in order. */
  readonly sent: Record<string, CalendarRow[]> = {};
  private issued = 0;

  /** The rows of an object the target holds under a subject, its copies in calendars aside. */
  called(objectApiName: 'Event' | 'Task', subject: string): CalendarRow[] {
    return (this.tables[objectApiName] ?? []).filter(
      (row) => row['Subject'] === subject && row['IsChild'] !== true,
    );
  }

  /** The copies the target made of an event, in the calendars of the users invited. */
  copies(): CalendarRow[] {
    return this.tables['Event'].filter((row) => row['IsChild'] === true);
  }

  insert(objectApiName: string, rows: readonly CalendarRow[]): InsertedRow[] {
    (this.sent[objectApiName] ??= []).push(...rows.map((row) => ({ ...row })));
    return rows.map((row) => {
      const refusal = writeAsTheOrg(objectApiName, 'create', row, {}, ASKED_BY);
      return refusal
        ? { id: '', success: false, errors: [`${refusal.statusCode}: ${refusal.message}`] }
        : this.take(objectApiName, row);
    });
  }

  private take(objectApiName: string, row: CalendarRow): InsertedRow {
    const refused = (why: string): InsertedRow => ({ id: '', success: false, errors: [why] });
    if (objectApiName === 'EventRelation') {
      const missing = ['EventId', 'RelationId'].filter((name) => (row[name] ?? '') === '');
      if (missing.length > 0) {
        return refused(
          `REQUIRED_FIELD_MISSING: Required fields are missing: [${missing.join(', ')}]`,
        );
      }
      const event = this.tables['Event'].find((each) => each['Id'] === row['EventId']);
      if (!event || event['IsChild'] === true) {
        return refused('INVALID_CROSS_REFERENCE_KEY: invalid cross reference id');
      }
      const id = this.add(objectApiName, row);
      if (String(row['RelationId']).startsWith('005')) {
        this.add('Event', { ...event, OwnerId: row['RelationId'], IsChild: true });
      }
      return { id, success: true, errors: [] };
    }
    const pattern = row['Recurrence2PatternText'];
    if (typeof pattern === 'string') {
      const many = Number(/COUNT=(\d+)/.exec(pattern)?.[1] ?? 1);
      const ids = Array.from({ length: many }, () => this.add(objectApiName, row));
      return { id: ids[0], success: true, errors: [] };
    }
    const id = this.add(objectApiName, row);
    if (row['IsRecurrence'] === true) {
      for (let i = 0; i < daysOf(row); i++) {
        this.add(objectApiName, { ...row, IsRecurrence: false, RecurrenceActivityId: id });
      }
    }
    return { id, success: true, errors: [] };
  }

  private add(objectApiName: string, row: CalendarRow): string {
    const id = `${PREFIXES[objectApiName] ?? 'a0X'}T${String(++this.issued).padStart(11, '0')}AAA`;
    const byDefault = objectApiName === 'Event' ? { IsChild: false, OwnerId: CALENDAR.owner } : {};
    (this.tables[objectApiName] ??= []).push({ ...byDefault, ...row, Id: id });
    return id;
  }
}
