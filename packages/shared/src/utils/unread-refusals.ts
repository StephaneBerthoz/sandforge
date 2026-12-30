/**
 * What stopped a request before it wrote: a selection Autopilot can plan
 * nothing of, an answer of the org that could not be read whole, a file of
 * this machine that is not as it was written, a record no Apex test class can be
 * made of. A page has no words of its own for their codes, where they have
 * one: each is one of the refusals `refusal-words.ts` reads.
 */
import { wording, type Wording } from './wordings.js';

/** Why a scan of Autopilot makes no plan, an object after another, and what lifts it. */
export const NOT_PLANNED: readonly Wording[] = [
  wording(
    'refusals.notPlanned.title',
    'Nothing was planned: part of the selection cannot be copied as asked.',
  ),
  wording(
    'refusals.notPlanned.unknown',
    'The source org shows its user no object {{names}}: check the name, or give that user Read on it.',
  ),
  wording(
    'refusals.notPlanned.notDescribed',
    'The source org did not describe {{links}}: start again, once the source is reconnected if its session expired.',
  ),
  wording(
    'refusals.notPlanned.notCounted',
    'The source org did not count the records of {{links}}: start again, once the source is reconnected if its session expired.',
  ),
  wording(
    'refusals.notPlanned.noCreate',
    'The user the target is written as may not create {{names}}: give that user Create on it.',
  ),
  wording(
    'refusals.notPlanned.neverCopied',
    "No copy creates {{names}} in the target: it is the org's setup, a package's catalogue, or written by the platform itself.",
  ),
  wording(
    'refusals.notPlanned.orLeaveOut',
    'Or leave the object out of the selection, then start again.',
  ),
  wording('refusals.notPlanned.leaveOut', 'Leave it out of the selection, then start again.'),
];

/** Why no Apex test class was made of a record, and what makes one. */
export const NO_APEX_CLASS: readonly Wording[] = [
  wording(
    'refusals.asApex.notLoaded',
    'Forge is not loaded in this window yet: ask again in a few seconds.',
  ),
  wording(
    'refusals.asApex.underWay',
    'An Apex test class is already being written in this window: ask again once it has ended, its save dialog answered. No other was started.',
  ),
  wording(
    'refusals.asApex.forgeRunning',
    'A Forge run is under way in this window: ask again once it has ended.',
  ),
  wording(
    'refusals.asApex.className',
    '{{file}} names no Apex class: a letter first, then letters, digits and single underscores, 40 at most, no underscore last. Save it under such a name.',
  ),
  wording(
    'refusals.asApex.fileThere',
    '{{file}} is there already: save the class under another name.',
  ),
  wording('refusals.asApex.fileThere', '{{file}} is there already.'),
  wording(
    'refusals.asApex.nothing',
    'The clone of this record creates no record: the record was not read, or every record was held back. Check the Record ID and that you can see it.',
  ),
  wording(
    'refusals.asApex.tooMany',
    'The record and what the clone takes with it make {{number}} records, past the {{max}} a test class holds. Take fewer: the depth Direct only, a smaller number of records per object, or a record with less under it.',
  ),
  wording(
    'refusals.asApex.required',
    "{{names}} must name a record, and the one [it names|they name] is not created by the class: the org already holds it, and a test does not see the org's records. Start from that record instead, or choose the depth Deep.",
  ),
  wording(
    'refusals.asApex.requiredNever',
    "{{names}} must name a record of {{objects}}, which no clone creates, whatever its depth, and a test does not see the org's own. Start from another record, such as the one it belongs to, or choose the depth Direct when the one set is deeper.",
  ),
  wording(
    'refusals.asApex.recordItself',
    'The clone does not create the record itself, and a class without it is of no use. Start from a record it belongs to instead.',
  ),
  wording(
    'refusals.asApex.recordItselfWhy',
    'The clone does not create the record itself ({{why}}), and a class without it is of no use. Start from a record it belongs to instead.',
  ),
  wording(
    'refusals.asApex.asReadAll',
    'The clone did not anonymize the records, and the class would hold the personal data of the org as read.',
  ),
  wording(
    'refusals.asApex.asRead',
    'The clone did not anonymize {{names}}, and the class would hold the personal data of the org as read. Choose a smaller depth to leave a related record out, or start from a record that leaves the field empty.',
  ),
  wording('refusals.asApex.notWritten', 'No class was written.'),
];

/** What the org, or this machine, did not give back whole. */
export const NOT_READ: readonly Wording[] = [
  wording(
    'refusals.notRead.filterTooLong',
    'Scoped clone for {{apiName}}: its filter leaves a Salesforce query URI no room for a single record Id. Shorten the filter on this object and run it again.',
  ),
  wording(
    'refusals.notRead.duplicateSets',
    'What the duplicate rules of the target reported of these records could not be read ({{why}}): nothing was deleted. Delete them again once the org answers.',
  ),
  wording(
    'refusals.notRead.keptChanging',
    '{{number}} record(s) of {{apiName}} were written between two reads of their columns {{max}} times in a row: they could not be read as one write left them.',
  ),
  wording(
    'refusals.notRead.cutShort',
    'READ_CUT_SHORT: The read of {{apiName}} reached its bound of {{number}} rows with more left in the org, and stopped rather than go on with part of them. Filter what it reads, or split it into smaller reads.',
  ),
  wording(
    'refusals.notRead.cutShortAny',
    'READ_CUT_SHORT: The read reached its bound of {{number}} rows with more left in the org, and stopped rather than go on with part of them. Filter what it reads, or split it into smaller reads.',
  ),
  wording(
    'refusals.notRead.fileHeldBy',
    '{{file}} was not changed: other commands kept writing it for {{number}} s, process {{job}} of {{host}} the last. Run the command again once they end; if none runs, delete {{lock}} first.',
  ),
  wording(
    'refusals.notRead.fileHeld',
    '{{file}} was not changed: other commands kept writing it for {{number}} s. Run the command again once they end; if none runs, delete {{lock}} first.',
  ),
  wording(
    'refusals.notRead.noId',
    'The org answered a {{apiName}} row with no record id: its ids are not read.',
  ),
  wording('refusals.notRead.noId', '{{apiName}} answered a record without its Id.'),
  wording(
    'refusals.notRead.emptyPages',
    'The org kept answering empty pages of {{apiName}} without saying it was done: {{number}} id(s) read, the rest not.',
  ),
  wording(
    'refusals.notRead.noNextPage',
    'the org answered {{number}} rows of {{max}}, and no next page',
  ),
  wording(
    'refusals.notRead.cutAnswer',
    'The connection to {{host}} was cut before the end of the answer.',
  ),
  wording(
    'refusals.notRead.orgKind',
    'The org gave no Organization record: whether it is a sandbox cannot be told.',
  ),
  wording(
    'refusals.notRead.edition',
    'The org did not say its edition (Organization.OrganizationType).',
  ),
  wording(
    'refusals.notRead.secretStorage',
    'Secret storage did not answer within {{number}} ms for org "{{quoted}}" — the OS keyring may be locked or unavailable.',
  ),
  wording('refusals.notRead.bulkJobs', 'Maximum concurrent bulk jobs reached'),
  wording(
    'refusals.notRead.bulkState',
    "The org's answer about Bulk API job {{job}} is not an ingest job's state (state: {{_}})",
  ),
  wording(
    'refusals.notRead.bulkOpen',
    'Bulk API job {{job}} is still open after its close was sent',
  ),
  wording(
    'refusals.notRead.fileStorage',
    'The target did not say how much file storage it has left.',
  ),
  wording('refusals.notRead.fileContent', 'The org answered with no file content.'),
  wording('refusals.notRead.noRequestLeft', 'No request left for these reads.'),
  wording('refusals.notRead.noRequestLeft', 'The run may send no request more.'),
  wording('refusals.notRead.notARunFile', 'it does not read as the file of a run'),
  wording('refusals.notRead.severalFiles', '{{number}} files, {{name}} the first: {{why}}'),
  // A checkpoint: what it reads of the org.
  wording('refusals.notRead.answer', 'The org answered a {{_}} that does not read as one: {{why}}'),
  wording(
    'refusals.notRead.fileLinks',
    'The links of the files of {{apiName}} could not be read whole: {{cause}}; read by the ids of its records, {{why}}',
  ),
  wording(
    'refusals.notRead.files',
    'The files the [links name|checkpoint names] could not be read by their ids: {{why}}',
  ),
  wording(
    'refusals.notRead.filesElsewhere',
    'The links of the files to delete to what the checkpoint does not hold could not be read: {{why}}',
  ),
  wording(
    'refusals.notRead.describes',
    'The describe of {{_}} names no record a link ties a file to.',
  ),
  wording('refusals.notRead.describes', 'The org’s global describe does not read as one.'),
  wording('refusals.notRead.describe', 'The org gave no describe of {{apiName}}.'),
  wording(
    'refusals.notRead.contactRelations',
    "The relations of the {{_}} records' contacts to other accounts could not be read ({{apiName}}): {{why}}",
  ),
  wording(
    'refusals.notRead.noCountOf',
    'The org gave no count of the {{apiName}} records it holds.',
  ),
  wording('refusals.notRead.noCount', 'The org gave no count of its records.'),
  wording(
    'refusals.notRead.notCounted',
    'The org did not count the records of {{apiName}}: {{why}}',
  ),
  wording(
    'refusals.notRead.deletedAlong',
    'The {{apiName}} records its deletion would delete too could not be read: {{why}}',
  ),
  wording(
    'refusals.notRead.bin',
    'The recycle bin of {{apiName}} could not be read whole: {{why}}',
  ),
  wording(
    'refusals.notRead.nothingKept',
    'None of the objects asked for can be kept in a checkpoint of {{org}}: {{text}}',
  ),
  wording(
    'refusals.notRead.otherOrg',
    'The snapshot was read from an org that did not say which it is, not from {{org}}: it is not kept.',
  ),
  wording(
    'refusals.notRead.otherOrg',
    'The snapshot was read from another org ({{_}}), not from {{org}}: it is not kept.',
  ),
  // A checkpoint: what this machine keeps of it.
  wording(
    'refusals.notRead.keptInPart',
    'The snapshot of {{apiName}} holds {{_}} records where its read kept {{_}}: it is not kept.',
  ),
  wording(
    'refusals.notRead.keptInPart',
    'The snapshot of {{apiName}} {{_}}: it cannot be indexed.',
  ),
  wording(
    'refusals.notRead.snapshotGone',
    'The checkpoint’s snapshot of {{apiName}} is not on this machine.',
  ),
  wording('refusals.notRead.snapshotChanged', 'The checkpoint’s snapshot of {{apiName}} {{_}}'),
  wording(
    'refusals.notRead.snapshotChanged',
    'The checkpoint holds no field prints of {{apiName}}.',
  ),
  wording('refusals.notRead.planCut', '{{_}}: the plan is not whole.'),
  wording('refusals.notRead.planCut', '{{_}}: the diff it was read from is not whole.'),
  wording('refusals.notRead.planCut', '{{_}} holds a line that is no record.'),
  wording(
    'refusals.notRead.planCut',
    "The fresh diff's reads do not hold every record its classes name to delete.",
  ),
  wording('refusals.notRead.rewindJournal', 'The rewind’s journal {{_}}'),
  wording('refusals.notRead.rewindJournal', 'No journal of this rewind is kept.'),
  // The time a request is given, and the Salesforce CLI.
  wording('refusals.notRead.timedOut', 'Operation "{{_}}" timed out after {{number}}ms'),
  wording('refusals.notRead.cliFailed', 'SF CLI failed with no output: {{why}}'),
  wording('refusals.notRead.cliAnswer', 'No JSON found in output ({{_}} chars): {{_}}'),
  wording(
    'refusals.notRead.cliAnswer',
    'Failed to parse SF CLI JSON: {{_}}. Output starts with: {{_}}',
  ),
  wording(
    'refusals.notRead.cliAnswer',
    'Failed to parse "{{_}}" output: no JSON found. Ensure Salesforce CLI (sf) is installed and the org is authenticated.',
  ),
  wording(
    'refusals.notRead.consumerKey',
    'The consumer key holds characters the Salesforce CLI does not accept.',
  ),
  wording(
    'refusals.notRead.cliSession',
    'Salesforce issued a refresh token the Salesforce CLI cannot store (unexpected characters).',
  ),
  // Any other of its files: last, for it holds whatever follows.
  wording('refusals.notRead.checkpointFiles', 'The checkpoint’s {{_}}'),
];
