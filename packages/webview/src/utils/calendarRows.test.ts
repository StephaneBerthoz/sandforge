import { describe, expect, it } from 'vitest';
import { invitesNoUser, isCalendarObject } from './calendarRows';

describe('isCalendarObject', () => {
  it('is an event or a task, and neither their relations nor another object', () => {
    expect(['Event', 'Task'].every(isCalendarObject)).toBe(true);
    expect(['EventRelation', 'TaskRelation', 'FeedItem'].some(isCalendarObject)).toBe(false);
  });
});

describe('invitesNoUser', () => {
  it('tells a clone of events without their relations from one that takes them', () => {
    const events = [{ objectApiName: 'Event' }];

    expect(invitesNoUser('Event', events)).toBe(true);
    expect(invitesNoUser('Event', [...events, { objectApiName: 'EventRelation' }])).toBe(false);
  });

  it('is never said of a task, which has no copy', () => {
    expect(invitesNoUser('Task', [{ objectApiName: 'Task' }])).toBe(false);
  });
});
