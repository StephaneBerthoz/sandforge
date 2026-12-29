/**
 * The two objects of a calendar. Of their rows a copy leaves out the copies of
 * an event in the calendars of its invitees, which Salesforce makes again, and
 * the row of a series, whose occurrences it writes one by one: said in words
 * of their own, as Salesforce would not write those occurrences by itself.
 */
export function isCalendarObject(objectApiName: string): boolean {
  return objectApiName === 'Event' || objectApiName === 'Task';
}
