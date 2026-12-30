/**
 * The two objects of a calendar. Of their rows a copy leaves out the copies of
 * an event in the calendars of its invitees, which Salesforce makes for a user
 * invited in the target, and the row of a series, whose occurrences it writes
 * one by one: said in words of their own, as Salesforce would not write those
 * occurrences by itself.
 */
export function isCalendarObject(objectApiName: string): boolean {
  return objectApiName === 'Event' || objectApiName === 'Task';
}

/**
 * Whether a clone invites no user of its events in the target, where
 * Salesforce then makes no copy of them in an invitee's calendar: one without
 * `EventRelation` among its objects. Never said of a task, which has none.
 */
export function invitesNoUser(
  objectApiName: string,
  cloned: ReadonlyArray<{ readonly objectApiName: string }>,
): boolean {
  return (
    objectApiName === 'Event' && !cloned.some((object) => object.objectApiName === 'EventRelation')
  );
}
