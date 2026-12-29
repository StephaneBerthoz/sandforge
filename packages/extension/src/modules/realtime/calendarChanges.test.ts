import { describe, expect, it, vi } from 'vitest';
import { calendarChangesNotWritten } from './calendarChanges.js';

const EVENT = '00U000000000001AAA';
const COPY = '00U000000000002AAA';

describe('calendarChangesNotWritten', () => {
  it('asks the source nothing of an object that has no calendar', async () => {
    const read = vi.fn();

    const found = await calendarChangesNotWritten(
      'Contact',
      [{ recordId: '003000000000001AAA', values: {} }],
      read,
    );

    expect(found.size).toBe(0);
    expect(read).not.toHaveBeenCalled();
  });

  it('reads the flags of the changes that do not say them alone', async () => {
    const read = vi.fn(async () => new Map([[COPY, { IsChild: true, IsRecurrence: false }]]));

    const found = await calendarChangesNotWritten(
      'Event',
      [
        { recordId: EVENT, values: { IsChild: false, IsRecurrence: false } },
        { recordId: COPY, values: { Subject: 'Moved' } },
      ],
      read,
    );

    expect([...found]).toEqual([[COPY, 'event-copy']]);
    expect(read).toHaveBeenCalledExactlyOnceWith([COPY], 'Id, IsChild, IsRecurrence');
  });

  it('goes by what a change says where the source refuses the read', async () => {
    const found = await calendarChangesNotWritten(
      'Task',
      [
        { recordId: '00T000000000001AAA', values: { IsRecurrence: true, Subject: 'Call' } },
        { recordId: '00T000000000002AAA', values: { Subject: 'Call' } },
      ],
      async () => {
        throw new Error('INVALID_FIELD: IsRecurrence');
      },
    );

    expect([...found]).toEqual([['00T000000000001AAA', 'series']]);
  });
});
