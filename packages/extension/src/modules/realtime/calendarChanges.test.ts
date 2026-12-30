import { describe, expect, it, vi } from 'vitest';
import { calendarChangesNotWritten } from './calendarChanges.js';

const EVENT = '00U000000000001AAA';
const COPY = '00U000000000002AAA';

const EVENT_FIELDS = ['Id', 'Subject', 'IsChild', 'IsRecurrence'];

/** A source whose user sees `fields`, and whose reads by Id answer `rows`, or refuse. */
function source(fields: string[] | Error, rows: Record<string, Record<string, unknown>> | Error) {
  return {
    fields: vi.fn(async () => {
      if (fields instanceof Error) throw fields;
      return new Set(fields);
    }),
    read: vi.fn(async (_ids: string[], _select: string) => {
      if (rows instanceof Error) throw rows;
      return new Map(Object.entries(rows));
    }),
  };
}

describe('calendarChangesNotWritten', () => {
  it('asks the source nothing of an object that has no calendar, nor of changes that say it all', async () => {
    const org = source(EVENT_FIELDS, {});

    const ofContacts = await calendarChangesNotWritten(
      'Contact',
      [{ recordId: '003000000000001AAA', values: {} }],
      org,
    );
    const said = await calendarChangesNotWritten(
      'Event',
      [{ recordId: EVENT, values: { IsChild: false, IsRecurrence: false } }],
      org,
    );

    expect([ofContacts, said].map((all) => [...all.notWritten, ...all.untold])).toEqual([[], []]);
    expect(org.fields).not.toHaveBeenCalled();
    expect(org.read).not.toHaveBeenCalled();
  });

  it('reads the flags of the changes that do not say them alone', async () => {
    const org = source(EVENT_FIELDS, { [COPY]: { IsChild: true, IsRecurrence: false } });

    const { notWritten, untold } = await calendarChangesNotWritten(
      'Event',
      [
        { recordId: EVENT, values: { IsChild: false, IsRecurrence: false } },
        { recordId: COPY, values: { Subject: 'Moved' } },
      ],
      org,
    );

    expect([...notWritten]).toEqual([[COPY, 'event-copy']]);
    expect([...untold]).toEqual([]);
    expect(org.read).toHaveBeenCalledExactlyOnceWith([COPY], 'Id, IsChild, IsRecurrence');
  });

  it('reads the flags the source shows, whichever it hides', async () => {
    const org = source(['Id', 'Subject', 'IsChild'], { [COPY]: { IsChild: true } });

    const { notWritten, untold } = await calendarChangesNotWritten(
      'Event',
      [{ recordId: COPY, values: { Subject: 'Moved' } }],
      org,
    );

    expect([...notWritten]).toEqual([[COPY, 'event-copy']]);
    expect([...untold]).toEqual([]);
    expect(org.read).toHaveBeenCalledExactlyOnceWith([COPY], 'Id, IsChild');
  });

  it('says it cannot tell a copy where the source hides its flag', async () => {
    const org = source(['Id', 'Subject', 'IsRecurrence'], { [COPY]: { IsRecurrence: false } });

    const { notWritten, untold } = await calendarChangesNotWritten(
      'Event',
      [
        { recordId: COPY, values: {} },
        { recordId: EVENT, values: { IsChild: false } },
      ],
      org,
    );

    expect([...notWritten]).toEqual([]);
    expect([...untold]).toEqual([[COPY, { about: 'copy', hidden: 'IsChild' }]]);
  });

  it.each([
    ['the fields', source(new Error('INVALID_SESSION_ID'), {})],
    ['the records', source(EVENT_FIELDS, new Error('INVALID_SESSION_ID'))],
  ])('says it cannot tell the changes left when the source refuses %s, by why', async (_, org) => {
    const { notWritten, untold } = await calendarChangesNotWritten(
      'Event',
      [
        { recordId: COPY, values: { Subject: 'Moved' } },
        { recordId: EVENT, values: { IsChild: true, Subject: 'Moved' } },
      ],
      org,
    );

    expect([...notWritten]).toEqual([[EVENT, 'event-copy']]);
    expect([...untold]).toEqual([[COPY, { about: 'copy', refused: 'INVALID_SESSION_ID' }]]);
  });

  it('goes by what a change of a task says, and says of the others that it was refused', async () => {
    const org = source(['Id', 'IsRecurrence'], new Error('UNKNOWN_EXCEPTION'));

    const { notWritten, untold } = await calendarChangesNotWritten(
      'Task',
      [
        { recordId: '00T000000000001AAA', values: { IsRecurrence: true, Subject: 'Call' } },
        { recordId: '00T000000000002AAA', values: { Subject: 'Call' } },
      ],
      org,
    );

    expect([...notWritten]).toEqual([['00T000000000001AAA', 'series']]);
    expect([...untold]).toEqual([
      ['00T000000000002AAA', { about: 'series', refused: 'UNKNOWN_EXCEPTION' }],
    ]);
  });

  it('says of an event it knows for no copy that it may be a series, when the read was refused', async () => {
    const org = source(EVENT_FIELDS, new Error('UNKNOWN_EXCEPTION'));

    const { untold } = await calendarChangesNotWritten(
      'Event',
      [{ recordId: EVENT, values: { IsChild: false } }],
      org,
    );

    expect([...untold]).toEqual([[EVENT, { about: 'series', refused: 'UNKNOWN_EXCEPTION' }]]);
  });

  it('takes a task for one of its own where the source hides what tells a series', async () => {
    const org = source(['Id', 'Subject'], {});

    const { notWritten, untold } = await calendarChangesNotWritten(
      'Task',
      [{ recordId: '00T000000000002AAA', values: { Subject: 'Call' } }],
      org,
    );

    expect([...notWritten, ...untold]).toEqual([]);
    expect(org.read).not.toHaveBeenCalled();
  });
});
