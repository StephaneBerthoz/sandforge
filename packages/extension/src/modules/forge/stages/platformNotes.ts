/**
 * What the line that ends an object says of its rows the platform writes with
 * a record of the run, which the run links to and never sends: a person
 * account's contact, the owner's member and split of an opportunity, the
 * contact role an opportunity comes with. A simulation wrote nothing, and the
 * platform neither: its line ends "1 would be inserted, 1 would be written by
 * the platform with their person account".
 */

/** What a line says the platform did with rows of the run: a simulation wrote nothing, nor did it. */
export const writtenIn = (config: { readonly dryRun: boolean }): string =>
  config.dryRun ? 'would be written' : 'written';

/**
 * What a line says of the contacts the platform wrote with their person
 * account: those of the object's rows it linked to the one the platform
 * wrote, and those of the person accounts of a sample whose contact its plan
 * did not draw (`contactWithItsAccount`), said apart — the run's count of
 * them (`ExecutionSummary.writtenByThePlatform`). A sample that copied 70
 * person accounts whole and drew 10 of their contacts ended Contact on "10
 * written by the platform with their person account", its gate, its JSON and
 * its verification saying 70.
 */
export function withTheirAccountNote(
  written: string,
  linked: number,
  outsideTheSample = 0,
): string {
  const all = linked + outsideTheSample;
  if (all <= 0) return '';
  const outside =
    outsideTheSample > 0
      ? ` (${outsideTheSample} of them outside the sample, with an account the run wrote)`
      : '';
  return `, ${all} ${written} by the platform with their person account${outside}`;
}

/**
 * What the line of an object of an opportunity's team says of its rows linked
 * to the target's records, read whole or page by page: the owner's member and
 * split, which the platform writes with the opportunity, and the rows of a
 * team the target held already. Said as "linked to records already in the
 * target", a page counted the platform's records of the run's opportunity
 * among the records the target held before the run.
 */
export function teamLinkedNote(written: string, owners: number, others: number): string {
  return (
    (owners > 0
      ? `, ${owners} ${written} by the platform with their opportunity, for its owner`
      : '') +
    (others > 0 ? `, ${others} on the team of their opportunity in the target already` : '')
  );
}

/**
 * What the line of the contact roles says of those linked to the one the
 * platform wrote with their opportunity, for the contact it went in with:
 * how many, and how many of them an update gave the source's fields the
 * platform's record lacked. See `linkTheRolesThePlatformWrote`.
 */
export function rolesWithTheirOpportunityNote(
  written: string,
  linked: number,
  given: number,
): string {
  if (linked === 0) return '';
  const fields =
    given > 0 ? `, ${given} given the source's fields ${given === 1 ? 'it' : 'they'} lacked` : '';
  return `, ${linked} ${written} by the platform with their opportunity, for its contact${fields}`;
}

/**
 * What the line of the tasks says of those linked to the ones Salesforce
 * wrote with the run's emails: how many, and how many of them an update gave
 * the source's fields. See `EmailTasks`.
 */
export function tasksWithTheirEmailNote(written: string, linked: number, given: number): string {
  if (linked === 0) return '';
  const fields =
    given > 0 ? `, ${given} given the source's fields ${given === 1 ? 'it' : 'they'} lacked` : '';
  return `, ${linked} ${written} by the platform with their email${fields}`;
}
