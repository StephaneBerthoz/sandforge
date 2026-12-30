import { describe, expect, it } from 'vitest';
import { isCalendarObject } from '../../utils/calendarRows';
import { isOfACalendar } from './calendarLeftOut';

describe('the rows of a calendar left out of a dataset', () => {
  it('names the objects the pages that copy records name', () => {
    const objects = ['Event', 'Task', 'EventRelation', 'TaskRelation', 'EmailMessage', 'Account'];

    expect(objects.filter((objectApiName) => isOfACalendar({ objectApiName }))).toEqual([
      'Event',
      'Task',
    ]);
    expect(objects.filter(isCalendarObject)).toEqual(['Event', 'Task']);
  });
});
