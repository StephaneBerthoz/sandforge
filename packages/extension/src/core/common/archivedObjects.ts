/**
 * The objects whose old rows an org archives, in a module that imports
 * nothing: what deletes, masks and reads back records asks it as it loads,
 * and what reads the ids of whole tables loads them all.
 */

/**
 * The activities an org archives, which a query no longer answers once they
 * are: read through `queryAll`, the recycle bin left out by the statement.
 */
export const ARCHIVED_ACTIVITIES: ReadonlySet<string> = new Set(['Task', 'Event']);
