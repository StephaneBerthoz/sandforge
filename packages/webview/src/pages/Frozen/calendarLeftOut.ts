/**
 * The two objects of `utils/calendarRows.ts`, whose rows left out of a dataset
 * are said in words of their own. Named here: imported, that module is one
 * more file this page fetches before it paints, the pages that copy records
 * sharing it.
 */
const CALENDAR_OBJECTS: ReadonlySet<string> = new Set(['Event', 'Task']);

/** Whether the rows left out of an object are those of a calendar. */
export function isOfACalendar({ objectApiName }: { readonly objectApiName: string }): boolean {
  return CALENDAR_OBJECTS.has(objectApiName);
}
