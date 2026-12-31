import type { TransformRuleType } from '@sandforge/shared';

/**
 * What a Real-Time session says in its own words: its notes, its
 * notifications, its name in Live Operations. Each is said through a `Say`, in
 * the editor's language; the bundles of `l10n/` are keyed by these texts.
 */
export const SESSION_TEXTS = {
  title: 'Real-time sync',
  named: 'Real-time sync of {count} objects',
  namedOne: 'Real-time sync of 1 object',

  // Its notes.
  objectNote: '{object}: {note}',
  replayedSinceListened:
    '{object}: no change had come when it was last listened to, more than three days ago, so ' +
    'every change the org still holds is replayed. Changes older than that were not received; a ' +
    'Sync run brings the target up to date.',
  replayedAllHeld:
    '{object}: the org no longer holds the point it was last read to (replay id {replayId}), ' +
    'so every change it still holds — up to three days — is replayed instead. ' +
    'Changes older than that were not received; a Sync run brings the target up to date.',
  alongCount: '{object}: {count}',
  wentAlongOne:
    'With the 1 record of {object} the session deleted, the target also deleted what hung from ' +
    'it there, whoever made it: {along}.',
  wentAlong:
    'With the {count} records of {object} the session deleted, the target also deleted what hung ' +
    'from them there, whoever made it: {along}.',
  wentAlongUnread:
    'What hung in the target from the records of {object} the session deleted could not all be ' +
    'read ({reason}): more may have been deleted with them than is said.',
  notComingBackOne:
    '{object}: 1 record was deleted before a record it hangs from or names, which the session ' +
    'deleted too. Salesforce does not restore it from the recycle bin: the removal of the ' +
    'session cannot bring it back.',
  notComingBack:
    '{object}: {count} records were deleted before a record they hang from or name, which the ' +
    'session deleted too. Salesforce restores none of them from the recycle bin: the removal of ' +
    'the session cannot bring them back.',
  restoredOnlyWithAnotherOne:
    '{object}: 1 record is gone for good. Salesforce restores a record of this object only ' +
    'along with the one it hangs from, when it was deleted with it: the removal of the ' +
    'session cannot bring it back.',
  restoredOnlyWithAnother:
    '{object}: {count} records are gone for good. Salesforce restores a record of this ' +
    'object only along with the one it hangs from, when it was deleted with it: the removal ' +
    'of the session cannot bring them back.',
  relationMadeAgain:
    '1 relation of a contact to another account is gone for good: Salesforce does not ' +
    'restore it from the recycle bin. The removal of the session makes it again, with its ' +
    'role and its dates, under a new Id.',
  relationsMadeAgain:
    '{count} relations of contacts to other accounts are gone for good: Salesforce restores ' +
    'none of them from the recycle bin. The removal of the session makes each again, with ' +
    'its role and its dates, under a new Id.',
  relationUnkept:
    '1 relation of a contact to another account is gone for good: Salesforce does not ' +
    'restore it from the recycle bin, and the removal of the session cannot make it again, ' +
    'what it held not having been kept.',
  relationsUnkept:
    '{count} relations of contacts to other accounts are gone for good: Salesforce restores ' +
    'none of them from the recycle bin, and the removal of the session cannot make them ' +
    'again, what they held not having been kept.',
  relationsUnread:
    'The relations of the contacts deleted to other accounts could not be read in the target ' +
    '({reason}): how many are gone for good is not known, and the removal of the session ' +
    'cannot make them again.',
  priceAtStandardOne:
    '1 price that uses the standard price (UseStandardPrice) went in at the amount the target ' +
    'holds it at, not the one read in the source, as Salesforce requires.',
  pricesAtStandard:
    '{count} prices that use the standard price (UseStandardPrice) went in at the amount the ' +
    'target holds it at, not the one read in the source, as Salesforce requires.',
  listPriceLeftOutOne:
    '1 order product went in without the list price read in the source: it takes the amount of the ' +
    'price it points to in the target, as Salesforce requires.',
  listPricesLeftOut:
    '{count} order products went in without the list price read in the source: each takes the ' +
    'amount of the price it points to in the target, as Salesforce requires.',

  // Why it stopped, or did not start.
  reconnecting: 'The connection to the source org was closed ({reason}); reconnecting.',
  notReopened: 'The connection to the source org was closed ({reason}) and could not be reopened.',
  allRefused: 'The source org refused a subscription to every watched object.',
  alreadyRunning: 'A real-time session is already running ({id}). Stop it before starting another.',
  alreadyStarting:
    'A real-time session is already being started: answer what it asks, or wait until it runs, ' +
    'then stop it before starting another.',
  guardRefused:
    'The target org is protected by the Production Guard, which did not allow the writes.',

  // What its end left.
  heldDropped:
    '{count} changes held for a decision were not applied: the session that held them has stopped.',
  heldDroppedOne:
    '1 change held for a decision was not applied: the session that held it has stopped.',
  notAllKept:
    'What the session wrote could not all be kept ({reason}): deleting it may leave some of it in ' +
    'the target.',

  // What became of a decision on a held change.
  decisionNotApplied: 'The decision on {change} was not applied: {reason}',
  oneNotApplied: '1 decision was not applied: {reason}',
  someNotApplied: '{count} decisions were not applied: {reason} (the first reason)',
  refused: 'refused',
  appliedInPart:
    'Applied in part: {changes}. A later change of the same record, already written to the ' +
    'target, carries these fields.',
  changeWithout: '{change} without {fields}',
  andMore: '{changes}; and {count} more',
  noSession: 'No real-time session is running: the change it held was dropped when it stopped.',
  noLongerHeld:
    'This change is no longer held: the session that held it has stopped, or it was already ' +
    'decided.',
  laterWritten:
    'A later change of this record was written to the target after this one was held: written ' +
    'now, it would put older values over it. Keep the target, which holds the later change.',
  editedSinceShown:
    'Someone edited the record in the target after the change was shown for a decision, so nothing ' +
    'was written. Conflicts shows what the record holds now: decide again.',
  editedSinceDeletionShown:
    'Someone edited the record in the target after its deletion was shown for a decision, so ' +
    'nothing was deleted. Open the record in the target, then decide again.',
  deletionDecidedWhole:
    'A deletion is decided whole: delete the record in the target, or keep it there.',

  // Why a change was not written.
  overflow:
    'The org sent an overflow notice instead of this change: one transaction changed more records ' +
    'than change events carry. A Sync run brings the target up to date.',
  noRecordNamed: 'The change named no record.',
  deleteRefused: 'Delete refused.',
  writeRefused: 'Write refused.',
  everyFieldRefused: 'The target refused every field of this change: {fields}.',
  notInTarget: 'the record it names is not in the target',
  noAnswer: 'The target answered nothing.',
  noAnswerForRecord: 'The target answered nothing for this record.',
  changedEachTime:
    'The target record changed again each time it was about to be written, so it was left as it ' +
    'is. A later change of the record is written as it comes; a Sync run brings this one.',
  unreadBeforeDeleted:
    'The record was not deleted: the target would not say whether someone had edited it since it ' +
    'was read ({reason}). Delete it in the target yourself if it is to go.',
  noKeyField: '{object} has no field {field} in the target org.',
  severalFound: '{count} records of {object} in the target have {field} = {key}.',
  keyAnonymized:
    'A Sync run or an earlier session copied this record and anonymized its {field}, left it out, ' +
    'or made the email or phone number it holds unreachable, and the session finds the record by ' +
    'it: written, the change would make a second {object} record. Match {object} by an external ' +
    'id no run changes or leaves out, or delete what that run or session created, in History on ' +
    'the Sync page or under Earlier sessions below.',
  madeSinceCopied:
    'No record in the target has this Id: it was made after the two orgs were copied. Match on an ' +
    'external id to copy records made since.',
  matchedOnFields:
    'No record in the target has this Id. The saved Sync configuration matches {object} on ' +
    '{fields}, which a Real-Time session does not: it finds a record by its Id or by an external ' +
    'id. Run the configuration from the Sync page to write this record, or match {object} by an ' +
    'external id.',
  deletedMatchedOnFields:
    'No record in the target has this Id. The saved Sync configuration matches {object} on ' +
    '{fields}, which a Real-Time session does not: it finds a record by its Id or by an external ' +
    'id. If a run copied this record, delete its copy in the target yourself, or match {object} ' +
    'by an external id.',
  deletedUnreadable:
    'The deleted record can no longer be read in the source (it left the recycle bin), so the ' +
    'record to delete in the target cannot be found.',
  sourceUnreadable:
    'The source record could not be read back, so its record in the target cannot be found.',
  sourceKeyBlank: 'The source record has no {field}, so its record in the target cannot be found.',
  sourceDeletedSince: 'The source record could not be read back: it was deleted since.',

  // Why a change of a calendar whose record the source did not tell was not written.
  copyUntold:
    "The source did not say whether this is a copy of an event in an invitee's calendar, which shares the key of its event: nothing was written or deleted in the target. {reason}",
  copyHidden:
    "The user the source is read as does not see {object}.{field}, which tells a copy of an event in an invitee's calendar from the event, and a copy shares the key of its event: nothing was written or deleted in the target. Give that user read access to it.",
  seriesUntold:
    'The source did not say whether this is the row of a whole series, which makes its occurrences again: it was not created in the target. {reason}',

  // Why a change of the contact of a person account was not written.
  accountNotHeld:
    'This is the contact of a person account, which the platform writes with its account and never ' +
    'by itself: the target does not hold that account. The change of the account says why; once ' +
    'it is written, a Sync run brings this one.',
  accountNotWatched:
    'This is the contact of a person account, which the platform writes with its account and never ' +
    'by itself: the target does not hold that account. Tick Auto-Sync for Account too, matched by ' +
    'an external id: the contact comes with it.',
  accountHeldTwice:
    'This is the contact of a person account, which the platform writes with its account and never ' +
    'by itself: {count} records of Account in the target have {field} = {key}.',
  deletedWithItsAccount:
    'This is the contact of a person account, which the platform deletes with its account and ' +
    'never by itself, and the target still holds that account. Have the session apply the ' +
    'deletions of Account too, or delete the account in the target.',

  // Why a saved configuration cannot say how an object is written.
  configGone: '{object}: the saved Sync configuration picked no longer exists.',
  configOtherOrgs: '{object}: the saved Sync configuration "{name}" runs between two other orgs.',
  configWithoutObject: '{object}: the saved Sync configuration "{name}" does not carry it.',
  configAnonymizes:
    '{object}: the saved Sync configuration "{name}" anonymizes what it copies, and a Real-Time ' +
    'session anonymizes nothing: its changes would go in as the source holds them. Run the ' +
    'configuration from the Sync page, which anonymizes them.',
  configFilters:
    '{object}: the saved Sync configuration "{name}" copies only the {object} records its filter ' +
    'keeps, and a Real-Time session writes every change of the object. Run the configuration from ' +
    'the Sync page, or match {object} by an external id to write all its changes.',
  configRelatedOnly:
    '{object}: the saved Sync configuration "{name}" copies only the {object} records related to ' +
    'those of its other objects, and a Real-Time session writes every change of the object. Run ' +
    'the configuration from the Sync page, or match {object} by an external id to write all its ' +
    'changes.',
  configRuleNoField:
    '{object}: the saved Sync configuration "{name}" cannot be applied. The rule {rules} on ' +
    '{object} names no field: open the configuration and pick its field. Without one it would ' +
    'change every field of every record, record types and lookups among them.',
  configRulesNoField:
    '{object}: the saved Sync configuration "{name}" cannot be applied. The rules {rules} on ' +
    '{object} name no field: open the configuration and pick their fields. Without one each would ' +
    'change every field of every record, record types and lookups among them.',
  configBadPattern:
    '{object}: the saved Sync configuration "{name}" cannot be applied. The rule {rules} has a ' +
    'pattern that is no regular expression: open the configuration and correct it, or remove the ' +
    'rule. Applied, it would have every change of the object fail.',
  configBadPatterns:
    '{object}: the saved Sync configuration "{name}" cannot be applied. The rules {rules} have ' +
    'patterns that are no regular expressions: open the configuration and correct them, or remove ' +
    'the rules. Applied, each would have every change of the object fail.',
  rulePattern: '{rule} on {field}, "{pattern}" ({reason})',
} as const;

/** The rules of a saved configuration, as the page names them. */
export const RULE_TEXTS: Readonly<Record<TransformRuleType, string>> = {
  uppercase: 'Uppercase',
  lowercase: 'Lowercase',
  trim: 'Trim',
  truncate: 'Truncate',
  prefix: 'Prefix',
  suffix: 'Suffix',
  replace: 'Replace',
  regex_replace: 'Regex replace',
  map_value: 'Map value',
  default_value: 'Default value',
  format_date: 'Format date',
  format_number: 'Format number',
  custom_formula: 'Custom formula',
};
