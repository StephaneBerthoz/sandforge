import { describe, expect, it } from 'vitest';
import { isCalendarObject } from './calendarRows';

describe('isCalendarObject', () => {
  it('is an event or a task, and neither their relations nor another object', () => {
    expect(['Event', 'Task'].every(isCalendarObject)).toBe(true);
    expect(['EventRelation', 'TaskRelation', 'FeedItem'].some(isCalendarObject)).toBe(false);
  });
});
