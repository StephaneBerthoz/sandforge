/**
 * What a run notes of an object its simulation could not have: what it did not
 * manage to read, to keep, or to tell while it wrote. Each is written here in
 * English, for the command line and its `--json`; the panel says it in its own
 * language, recognizing it by these words (`sync-notes.ts` of the shared
 * package), so that a word changed here changes there.
 */
export const RUN_NOTES = {
  /** An object the target refused whole, the run confirmed without it: after why. */
  leftOutAsConfirmed: (refusal: string): string =>
    `${refusal} Left out of the run, as confirmed before it wrote.`,
  rolesNotLookedUp: (why: string): string =>
    "The contact roles the platform wrote with the run's opportunities were not looked up, " +
    `so written as read: an opportunity may hold the role of its contact twice. ${why}`,
  emailTasksNotLookedUp: (why: string): string =>
    "The tasks the platform wrote for the run's emails were not looked up, so written as read: " +
    `an email may have its task twice. ${why}`,
  emailsWithoutTheirTask: (count: number): string =>
    `${count} email(s) on a case went in without the task they name, for the platform to write ` +
    'it as it ties them to their contacts, and it wrote none: the task is written beside, and ' +
    'only the creation of an email names one.',
  // The tasks of emails an earlier run copied, which this run tied to their contacts.
  lateTiesGiven: (tasks: number): string =>
    `${tasks} task(s) of emails an earlier run copied were deleted by the platform as it tied ` +
    'those emails to their contacts: the ones it wrote in their place were given what they held.',
  lateTiesMadeAgain: (tasks: number): string =>
    `${tasks} task(s) of emails an earlier run copied were deleted by the platform as it tied ` +
    'those emails to other contacts: made again as they were.',
  lateTiesDeleted: (tasks: number): string =>
    `${tasks} task(s) the platform wrote as it tied emails an earlier run copied were deleted: ` +
    'an earlier run had copied those of their contacts already.',
  lateTiesLost: (tasks: number, ids: string, why: string): string =>
    `${tasks} task(s) of emails an earlier run copied were deleted by the platform as it tied ` +
    `those emails to their contacts, and not made again as they were, ${ids}: ${why}. Look for ` +
    "them in the target's recycle bin.",
  lateTiesTwice: (tasks: number, ids: string, why: string): string =>
    `${tasks} task(s) the platform wrote as it tied emails an earlier run copied stand beside ` +
    `those an earlier run copied and could not be deleted, for you to delete, ${ids}: ${why}`,
  lateTiesUnread: (why: string): string =>
    'The tasks of the emails an earlier run copied, which this run tied to their contacts, were ' +
    `not all looked up: an email may have its task twice. ${why}`,
  earlierRunsUnread: (why: string): string =>
    `What earlier runs of this configuration wrote could not be read (${why}): ` +
    'a lookup at a record one of them wrote went as the source holds it.',
  /** Said once, when pairs of what the run wrote could not all be kept. */
  linksUnkept: (why: string): string =>
    `Which record of the target each record this run wrote became could not all be kept ` +
    `(${why}): a later run may send a lookup at one of them as the source holds it.`,
  /** Said when the records left without the contact of a person account could not be looked for. */
  personLookupsUnread: (why: string): string =>
    `Whether earlier runs left records without the contact of a person account could not be ` +
    `told (${why}): the next run looks again.`,
  watermarkUnsaved: (why: string): string =>
    `The watermark could not be saved, so the next run reads from the previous one: ${why}`,
  /** Said of an object the target held no record of, when that could not be kept for the next run. */
  emptiedUnkept: (why: string): string =>
    `The target held no record of this object, which could not be kept for the next run (${why}): ` +
    'unless this run wrote every record, run the configuration in full the next time.',
  ownWritesUnread: (why: string): string =>
    `When this run wrote its records could not be read back (${why}): under newest wins, ` +
    'the next run may take these writes for edits made in the target.',
  owedUnsettled: (why: string): string =>
    `The lookups owed that this run set, found set or found gone could not all be kept ` +
    `as paid (${why}): the next run reads them again and leaves them as they are.`,

  // The deletions of the source, a record left to go with the one it hangs from.
  hangingFromUnread: (objectApiName: string, why: string): string =>
    `What some records of ${objectApiName} hang from could not be read in the target ` +
    `(${why}): each was sent on its own, and the removal of the ` +
    'run cannot bring back one whose parent it deleted after.',
  relationsMadeAgain: (relations: number): string =>
    `${relations} relation(s) of contacts to other accounts are gone for good: Salesforce ` +
    'restores none of them from the recycle bin. The removal of the run makes each again, with ' +
    'its role and its dates, under a new Id.',
  relationsUnkept: (relations: number, why: string): string =>
    `${relations} relation(s) of contacts to other accounts are gone for good: Salesforce ` +
    'restores none of them from the recycle bin, and the removal of the run cannot make them ' +
    `again, what they held not having been kept (${why}).`,
  relationsUnread: (why: string): string =>
    'The relations of these contacts to other accounts could not be read in the target ' +
    `(${why}): how many go for good with what the run deletes is not known, and its removal ` +
    'cannot make them again.',
  goneWithTheirsUnknown: (records: number, objectApiName: string, parent: string): string =>
    `Whether ${records} record(s) of ${objectApiName} were deleted with the record(s) of ` +
    `${parent} they hang from is not known, the answer to that delete being lost: the next run looks ` +
    'for them.',
  notComingBack: (records: number, objectApiName: string): string =>
    `${records} record(s) of ${objectApiName} were deleted before a record they hang from or ` +
    'name, which the run deleted too: Salesforce restores none of those from the recycle bin, ' +
    'so the removal of the run cannot bring them back.',
  restoredOnlyWithAnother: (records: number, objectApiName: string): string =>
    `${records} record(s) of ${objectApiName} are gone for good: Salesforce restores a record ` +
    'of this object only along with the one it hangs from, when it was deleted with it. The ' +
    'removal of the run cannot bring them back.',
} as const;
