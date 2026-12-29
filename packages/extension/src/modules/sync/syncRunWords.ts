/**
 * What a Sync calls its runs and the step each is at, in the log, the audit
 * trail and Live Operations. The panel says them in its own language: it knows
 * each by these words (`syncOperationWords`), so one changed here is changed
 * there with it.
 */

/** What asked for a run, or a simulation, when it was not the Sync page. */
type AskedBy = 'Pipeline' | 'Scheduled';

/** A run, by how many objects it writes and by what asked for it. */
export const syncRunWords = (objects: number, askedBy?: AskedBy): string =>
  askedBy ? `${askedBy} sync of ${objects} object(s)` : `Sync ${objects} object(s)`;

/** A simulation, by how many objects it reads. */
export const syncSimulationWords = (objects: number, askedBy?: 'Pipeline'): string =>
  `${askedBy ? 'Pipeline simulation' : 'Simulation'} of a sync of ${objects} object(s), ` +
  'writing nothing';

/** The removal of what a run created, and the values it gives back. */
export const syncRemovalWords = (created: number, givenBack: number): string =>
  `Removing ${created} record(s) and file(s) a Sync run created` +
  (givenBack > 0
    ? `, and giving ${givenBack} record(s) it wrote over or deleted their values back`
    : '');

/** The object a simulation is at. */
export const simulatingWords = (objectApiName: string): string => `Simulating ${objectApiName}`;

/** The Bulk API job a run is at, its rows streamed or not. */
export const jobWords = (
  how: 'Bulk' | 'Streaming',
  operation: string,
  objectApiName: string,
): string => `${how} ${operation} ${objectApiName}`;

/** The rows sent a second time, each alone, for the record the rule names. */
export const sentAgainWords = (objectApiName: string): string =>
  `Sending again rows a duplicate rule refused, ${objectApiName}`;
