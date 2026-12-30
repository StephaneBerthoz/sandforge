/**
 * What the DataOps page is refused, told by what the extension says of it,
 * for the panel to say it in its own language: a restore, a masking, a
 * verification, an erasure, a delete of the cleanup, and what a slice, a
 * backup or a template is refused for on its way.
 *
 * The extension writes each in English, for the command line and the log too.
 * They are recognized here word for word, so one changed where it is written
 * is changed here with it: `dataOpsRefusalWords.test.ts`, in the extension,
 * reads both. What the emptying is refused for is in `emptying-refusals.ts`,
 * which its own part of the page loads.
 */

import { MASKING_UNTOLD } from './masking-untold.js';
import { NEVER_MASKED_WAY, SETUP_NEVER_MASKED, USERS_NEVER_MASKED } from './never-masked.js';
import {
  wording,
  wordsIn,
  type SyncNoteWords,
  type Wording,
  type WordingLists,
} from './wordings.js';

/** Where the editor's backups are, as each refusal of one kept elsewhere says it. */
const ON_EACH_HOST =
  'VS Code lists a backup on every host, and keeps its records on the one where it was taken.';
const THAT_HOST = 'from a window on that host: this computer, WSL, an SSH host or a container.';

/** The way to the deletion of the field history, as Setup names it. */
const HISTORY_WAY =
  'In Setup, turn on "Enable Delete from Field History" (User Interface), then give the user ' +
  'the "Delete From Field History" permission in a permission set.';

const REFUSALS: readonly Wording[] = [
  // The org, held by another act of this machine.
  wording(
    'dataops.refused.busy',
    'A backup or rollback operation is already running for org {{_}}. Please wait for it to ' +
      'complete.',
  ),
  wording(
    'common.refusal.backupBusy',
    'A backup or rollback operation is already running for org {{_}}. Delete its backups once ' +
      'it has ended.',
  ),
  wording(
    'dataops.refused.busySlices',
    'A masking run in slices (set {{_}}) writes to org {{_}} now, and holds its backups and ' +
      'restores until it ends: wait for it, or stop it; once stopped, Resume masks the rest, ' +
      'and Abandon gives the set up.',
  ),
  wording(
    'common.refusal.guardMissing',
    'Production Guard is not initialized — infrastructure services missing',
  ),
  wording('common.refusal.guardBlocked', 'Operation blocked by Production Guard: {{why}}'),
  wording('common.refusal.guardDeclined', 'Operation cancelled by user (confirmation declined).'),
  wording(
    'dataops.refused.access',
    'CRUD_FLS_DENIED: nothing was written, as the connected user may not write all it would: ' +
      '{{denied:denied}}.',
  ),

  // Why the classification of a field stands unread, when the org refused nothing.
  wording('dataops.refused.noFieldListed', 'the org listed no field there'),
  wording('dataops.refused.noFieldFound', 'the org listed no field of any object'),

  // What it runs past the emails the org has left today, and the ways on.
  wording(
    'dataops.refused.emailsPast',
    '{{_}} would make {{name}} send {{sends:sends}}: past them, each record whose flow fails in ' +
      "the save is refused (CANNOT_EXECUTE_FLOW_TRIGGER), and the org's own emails stop for the " +
      'rest of the day.',
  ),
  wording(
    'dataops.refused.emailsWay',
    'Turn off what sends them, or [mask|restore|delete|erase|empty|undo] fewer records.',
  ),
  wording(
    'dataops.refused.emailsMuteWay',
    'Turn off what sends them, give the user it writes as the bypass that keeps them quiet (the ' +
      "confirmation's box that mutes the target's automation assigns {{_}} for {{_}} alone, and " +
      'what still sends then fits what is left today), or ' +
      '[mask|restore|delete|erase|empty|undo] fewer records.',
  ),
  wording('dataops.refused.emailsUnderMute', 'What sends them still runs under the mute.'),
  wording(
    'dataops.refused.emailsMuteShort',
    "The confirmation's box that mutes the target's automation would not keep enough of them quiet.",
  ),
  wording('dataops.refused.nothingDone', 'Nothing was [written|deleted].'),
  wording(
    ['common.callsRunning.jobNotNoted', 'dataops.refused.nothingDone'],
    'Bulk API job {{job}} could not be noted as ended on this machine ({{why}}). No record was ' +
      'read or written.',
  ),

  // A backup, and what a restore of it is refused for.
  wording('dataops.refused.backupGone', 'No backup found for operation {{_}}. Cannot rollback.'),
  wording('dataops.refused.backupGone', 'Backup not found: {{_}}'),
  wording(
    'dataops.refused.backupDamaged',
    'The backup of {{apiName}} is damaged at line {{at}} of its file: it holds no record there.',
  ),
  wording(
    'dataops.refused.backupDamaged',
    'The backup of {{apiName}} is damaged: its file holds no records.',
  ),
  wording(
    'dataops.refused.backupKeptPart',
    '{{why}} — the backup keeps the {{number}} record(s) read before it stopped, listed as ' +
      'partial: {{label}}.',
  ),
  wording(
    'dataops.refused.otherOrg',
    'Backup {{_}} was taken from org {{_}} and cannot be restored into org {{_}}. A restore ' +
      'writes back by record Id, and an Id belongs to the org that holds it: to bring these ' +
      'records from {{from}} into {{name}}, copy them with Forge or Sync.',
  ),
  ...(
    [
      ['dataops.refused.orgReplaced', 'and the restore into the org it is now was not confirmed.'],
      [
        'dataops.refused.orgReplacedUnasked',
        'and nothing here can ask whether to restore into the org it is now.',
      ],
    ] as const
  ).map(([key, end]) =>
    wording(
      key,
      'Restore not run: {{name}} answers as org {{_}}, not as org {{_}}, which backup {{_}} was ' +
        `taken from, ${end}`,
    ),
  ),
  // The backup of a Sync run kept here that does not read.
  ...(
    [
      [
        'dataops.refused.syncRemovalsUnread',
        'What the removals of the run {{_}} did is kept in {{path}}, which does not read ' +
          '({{why}}). Put that file back as it was; without it, move it away, and the run is ' +
          'read as one no removal deleted anything of.',
      ],
      [
        'dataops.refused.syncRunUnread',
        '{{path}} is kept for the run {{_}} and does not read as the file of a run. Put that ' +
          'file back as it was, or use the version of SandForge that wrote it; without it, move ' +
          'it away, and the run is read as one no longer kept.',
      ],
      ['dataops.refused.syncRunNotRead', 'It could not be read: {{why}}.'],
    ] as const
  ).map(([key, said]) =>
    wording(
      key,
      'The restore needs what this machine keeps of the Sync run {{_}}, to tell the records ' +
        `changed since from those it wrote. ${said} Nothing was restored.`,
    ),
  ),
  wording('dataops.refused.notJson', 'it is not JSON'),
  wording(
    'dataops.refused.restoreElsewhere',
    `The records of backup {{_}} are not on this host: ${ON_EACH_HOST} Nothing was written. ` +
      `Restore it ${THAT_HOST}`,
  ),
  wording(
    'dataops.refused.exportElsewhere',
    `The records of backup {{_}} are not on this host: ${ON_EACH_HOST} No file was made. ` +
      `Export it ${THAT_HOST}`,
  ),
  wording(
    'dataops.refused.slicesElsewhere',
    `The records of slice[|s] {{slices}} of set {{_}} are not on this host: ${ON_EACH_HOST} ` +
      `Nothing was written. Restore [it|them] ${THAT_HOST} Those of slice[|s] {{here}} are ` +
      "here: each restores alone from the set's slices, one restored before too.",
  ),
  wording(
    'dataops.refused.notASet',
    'Backup {{_}} holds no slices: restore it whole, without naming a slice.',
  ),
  wording(
    'dataops.refused.setOpen',
    'Set {{_}} is still open: its masking run stopped part way, and resumed it would mask ' +
      'again over what a restore puts back. Give it up first (Abandon), then restore it; or ' +
      'resume it to its end (Resume). Nothing was written.',
  ),
  wording(
    'dataops.refused.sliceUnknown',
    'Set {{_}} holds no slice {{slices}}: its slices are {{here}}. Nothing was written.',
  ),
  wording(
    'dataops.refused.allRestored',
    'Every slice of set {{_}} was restored already (the last on {{startedAt}}): nothing was ' +
      'written. Write every row back restores them again.',
  ),
  wording(
    'dataops.refused.sliceAlone',
    'Backup {{_}} is slice {{_}} of set {{_}}: a slice is deleted with its set, which holds the ' +
      'way back of every slice. Delete set {{_}} to delete it. Nothing was deleted.',
  ),
  wording(
    'dataops.refused.noStoreBackup',
    'A backup in slices writes each slice to the backup files, and this host keeps none.',
  ),

  // A masking, before it writes.
  wording('dataops.refused.neverMaskedUsers', USERS_NEVER_MASKED),
  wording('dataops.refused.neverMaskedSetup', SETUP_NEVER_MASKED),
  wording('dataops.refused.neverMaskedWay', NEVER_MASKED_WAY),
  wording(
    'dataops.refused.stoppedBeforeStart',
    'The masking run was cancelled before it wrote anything.',
  ),
  wording(
    'dataops.refused.countHeavy',
    '{{why}} The org gave up counting the {{apiName}} records the run would mask: mask in ' +
      'slices, which reads the object a slice at a time by Id and plans on the ' +
      "org's own figure when no count comes, or narrow the run from the command line with " +
      'sandforge dataops anonymize --object {{_}} --where on an indexed field, such ' +
      'as a range of CreatedDate. Nothing was masked.',
  ),
  wording(
    'dataops.refused.noStoreMasking',
    'A run in slices writes each slice to the backup files, and this host keeps none. Nothing ' +
      'was masked.',
  ),
  wording(
    'dataops.refused.runOpen',
    'A masking run of this template in slices is still open on {{name}} (set {{_}}, {{_}}, last ' +
      'moved {{startedAt}}): a new run would mask its rows again and write over where it ' +
      'stopped. Resume it (Resume), or give it up (Abandon), which masks nothing more and keeps ' +
      'its slices to restore. Nothing was masked.',
  ),
  wording(
    'dataops.refused.runNotSlices',
    'The run this one resumes was not in slices: it resumes as it ran, without slices, or Apply ' +
      'masks every record of its objects in slices. Nothing was masked.',
  ),
  wording('dataops.refused.noSnapshot', 'No snapshot was taken, so nothing was masked: {{why}}'),
  wording(
    'dataops.refused.partialSnapshot',
    'Snapshot {{_}} holds only part of the records the run would mask, so nothing was masked: a ' +
      'restore could not put back the rest ({{why}}).',
  ),
  wording(
    'dataops.refused.pastOneBackup',
    'Nothing was masked: {{_}} holds {{_}} record(s), more than the {{max}} a snapshot holds of ' +
      'one object.',
  ),
  ...(
    [
      ['dataops.refused.wayInSlices', '.'],
      [
        'dataops.refused.wayInSlicesOrCap',
        '; or raise sandforge.backup.maxRecordsPerObject in Settings (this run held {{_}}, ' +
          '1,000,000 at most).',
      ],
    ] as const
  ).map(([key, end]) =>
    wording(
      key,
      'Tick "Mask in slices" in the confirmation: {{names}} is then masked in {{number}} slices, ' +
        `each backed up just before it is masked${end}`,
    ),
  ),
  wording(
    'dataops.refused.encryptedUnread',
    'Nothing was masked: SandForge could not read whether the user it connects as sees ' +
      '{{names}} in clear ({{why}}), and the backup taken first might keep a mask ' +
      'as the value, which a restore would write over the field. Run it again once the org ' +
      'answers; or, to mask without a way back, apply the template with “Keep the values first” ' +
      'unticked in its confirmation.',
  ),
  wording(
    'dataops.refused.encrypted',
    'Nothing was masked: the user SandForge connects as reads {{names}} masked, ' +
      'without the View Encrypted Data permission, so the backup taken first would keep the mask ' +
      'as the value, and a restore would write it over the field. Give that user View Encrypted ' +
      'Data and run it again; or, to mask without a way back, apply the template with “Keep the ' +
      'values first” unticked in its confirmation.',
  ),
  wording(
    'dataops.refused.historyKept',
    'Nothing was written: this user cannot delete {{kept:kept}}.',
  ),
  wording('dataops.refused.historyWay', HISTORY_WAY),
  wording(
    'dataops.refused.feedWay',
    'The posts of a feed are deleted by a user who has access to Chatter. Deleting a post ' +
      'someone else made takes the "Modify All Data" permission, or "Moderate Chatter".',
  ),
  wording('dataops.refused.historyLeft', 'Or run it without deleting the history.'),
  wording(
    'dataops.refused.pastRequests',
    'not sent: it would go past the {{limit}} requests the run was given',
  ),
  wording(
    'dataops.refused.tooManySlices',
    'Nothing was masked: {{names}} would take more than the {{max}} slices a set holds, at ' +
      '{{number}} records a slice. Raise sandforge.backup.maxRecordsPerObject in Settings, up ' +
      'to 1,000,000, so that a slice holds more.',
  ),
  wording(
    'dataops.refused.diskShort',
    "Nothing was masked: the slices' snapshots take about {{needed}}, and {{name}} has {{free}} " +
      'free. To make room, delete the backups no longer needed in the Backups tab, or keep ' +
      'backups fewer days (sandforge.backup.maxAgeDays).',
  ),
  wording(
    'dataops.refused.otherMasking',
    'Another masking of {{_}} is under way: run {{_}}, begun at {{startedAt}} by [a VS Code ' +
      'window|a command line] of this machine (process {{pid}}), has not ended. Two at once mask ' +
      'the same records twice, and the snapshot of one may keep what the other wrote as the ' +
      // Said beside another refusal, it leaves out that nothing was written.
      "value to give back.[ Nothing was written.|] Wait for it to end, or tick the confirmation's " +
      'box that masks beside it, to mask all the same.',
  ),

  // One that cannot say on this machine where it goes, or that stops as it reads.
  wording(
    'dataops.refused.goingOnNotKept',
    'The masking wrote nothing: that it goes on could not be kept with snapshot {{_}} ({{why}}), ' +
      'whose verification would take what it leaves for masked. Resume it once this machine can ' +
      'write its store again.',
  ),
  wording(
    'dataops.refused.changedNotKept',
    'What {{number}} {{apiName}} record(s) hold since snapshot {{_}} read them could not be kept ' +
      '({{why}}), and nothing could give it back once written over: the masking stopped before it ' +
      'wrote them. Resume it once this machine can write its store again.',
  ),
  wording(
    'dataops.refused.sentNotNoted',
    'What this masking writes on {{number}} {{apiName}} record(s) could not be noted beside ' +
      'snapshot {{_}} ({{why}}), and nothing could tell a copy of it from what someone types: ' +
      'the masking stopped before it wrote them. Resume it once this machine can write its store ' +
      'again.',
  ),
  wording(
    'dataops.refused.runNotNoted',
    'Masking run {{_}} wrote nothing: that it writes {{_}} could not be noted before its first ' +
      'write ({{why}}), and without it a resume could carry on a run before it over what this ' +
      'one masks. Nothing was masked.',
  ),
  wording(
    'dataops.refused.pageNotPast',
    'The org answered a page of {{apiName}} that does not end past the page before it: masking ' +
      'stopped there rather than write the same rows again.',
  ),
  wording('dataops.refused.uncounted', 'The org did not say how many records {{apiName}} holds.'),
  wording(
    'dataops.refused.setWithoutObject',
    'The set of slices holds no {{apiName}}: nothing more was masked.',
  ),
  wording(
    'dataops.refused.sliceMoved',
    'The snapshot of slice {{at}} of {{apiName}} no longer holds the row the run stopped at: it is ' +
      'not the file the slice was masked from, and nothing more of it was masked.',
  ),

  // One left stopped, which could not be told of the records a restore puts back.
  ...MASKING_UNTOLD,

  // One given up.
  wording(
    'dataops.refused.journalHeld',
    'Nothing was given up: the journal of the run, {{path}}, could not be deleted ({{why}}). ' +
      'Close what holds it, or give yourself the right to write in its folder, and give the run ' +
      'up again.',
  ),
  wording(
    'dataops.refused.nothingToGiveUp',
    'No masking run of this template is open or stopped on {{name}}: there is nothing to give up.',
  ),
  wording(
    'dataops.refused.goesOn',
    'Masking run {{_}} is still going on: stop it first, or wait for its end. Nothing was given up.',
  ),

  // A template read, saved or deleted.
  wording('common.refusal.templateNotFound', 'Template "{{_}}" not found.'),
  wording(
    'dataops.refused.templateNameTaken',
    'A template named "{{name}}" already exists. Pick another name.',
  ),
  wording(
    'dataops.refused.templateShips',
    'Template "{{_}}" ships with SandForge and cannot be deleted.',
  ),
  wording(
    'dataops.refused.templateInUse',
    'Template "{{name}}" was not deleted: set {{_}} of its masking run in slices is still open on ' +
      '{{type}}. Resume it to its end ({{_}}), or give it up ({{_}}): its masked slices stay to ' +
      'restore. Then delete the template.',
  ),

  // A verification.
  wording(
    'dataops.verify.refused.notAMasking',
    '[Backup|Set] {{_}} keeps no masking: only the values a masking run kept before it wrote, ' +
      'whole or slice by slice, say what it masked. A masking typed on a command line always ' +
      'keeps them; on the page, leave Keep the values first ticked in its confirmation. Then ' +
      'verify the backup that run takes.',
  ),
  wording(
    'dataops.verify.refused.valuesGone',
    'No backup or set of slices "{{_}}" of this org is kept on this machine: [the run may have ' +
      'kept no value, |]the retention may have deleted it, or it was taken from another org.',
  ),
  wording(
    'dataops.refused.verifyRunning',
    'The masking run of backup {{_}} is still under way: verify it once it has ended.',
  ),
  wording(
    'dataops.refused.verificationGoneExport',
    'This verification is no longer held by this window: verify the masking again, then export ' +
      'its attestation.',
  ),
  wording(
    'dataops.refused.verificationGoneOpen',
    'This verification is no longer held by this window: verify the masking again, then open its ' +
      'records.',
  ),
  wording(
    'dataops.refused.recordNotListed',
    'This record is not one the verification found a value on.',
  ),
  wording('dataops.refused.orgGone', 'The org this verification read is no longer connected.'),
  wording(
    'dataops.refused.recordAddress',
    'Cannot open the record in "{{name}}": its instance URL must use HTTPS, got "{{_}}".',
  ),
  wording(
    'dataops.refused.recordAddress',
    'Cannot open the record in "{{name}}": its instance URL is not a valid URL.',
  ),
  wording(
    'dataops.refused.recordNoPage',
    'Cannot open the record in "{{name}}": the record is not one an address can be built for.',
  ),

  // The search, the export and the erasure of a person, and a delete of the cleanup.
  wording(
    'dataops.refused.searchGone',
    'This request has found nothing in this window. Search again: an export or an erasure only ' +
      'acts on the records a search found.',
  ),
  wording(
    'dataops.refused.notFoundBySearch',
    '{{number}} of the records to erase were not found by this request. Search again, and erase ' +
      'from what the search lists.',
  ),
  wording('dataops.refused.nothingErasable', 'Nothing can be erased.'),
  wording(
    'dataops.refused.emailNeverChanged',
    'Salesforce lets no one change an email sent or received, nor its addresses: delete the ' +
      'email instead.',
  ),
  wording(
    'dataops.refused.noEditRight',
    'The connected user may not edit {{label}} records: erase them with Delete instead, or have ' +
      'an admin grant Edit on {{type}} in a permission set.',
  ),
  wording(
    'dataops.refused.noDeleteRight',
    'The connected user may not delete {{label}} records: erase them with Anonymize in place ' +
      'instead, or have an admin grant Delete on {{type}} in a permission set.',
  ),
  wording(
    'dataops.refused.nothingLeftToErase',
    'Nothing is left to erase: the records found are no longer in the org.',
  ),
  wording(
    'dataops.refused.stoppedErasing',
    'Cancelled: {{number}} record(s) [deleted|overwritten] before the cancel; the rest were left ' +
      'as they are.',
  ),
  wording(
    'dataops.refused.noCleanupRight',
    'The connected user may not delete {{label}} records: Export keeps a copy of them, and an ' +
      'admin grants Delete on {{type}} in a permission set. Nothing was deleted.',
  ),
  wording(
    'dataops.refused.copiesByDate',
    'Copies of {{label}} records cannot be picked out by {{type}}: its values are dates and ' +
      'times, which this cleanup does not compare.',
  ),
  wording('dataops.refused.cleanupNoDate', '{{label}} records carry no date of last modification.'),
  wording(
    'dataops.refused.cleanupNotLookup',
    '{{apiName}} is not a lookup of {{label}} that can leave a record without its parent.',
  ),
  wording(
    'dataops.refused.cleanupLookupUnused',
    '{{type}} is filled on fewer than {{max}}% of {{label}} records[| that are person accounts]: ' +
      'the business does not rely on it, and a record without it is no orphan.',
  ),
  wording(
    'dataops.refused.cleanupNoKey',
    '{{apiName}} is not a field {{label}} records can be grouped by.',
  ),
  wording(
    'dataops.refused.nothingToClean',
    'No {{label}} record is left to delete for this recommendation.',
  ),

  // What one object of a scan, a search or an inventory could not be read for.
  wording('dataops.refused.notQueryable', '{{apiName}} cannot be queried.'),
  wording('dataops.refused.noFieldCount', 'The org answered no count for {{apiName}}.{{type}}.'),

  // A backup, as it is taken.
  wording(
    'dataops.refused.backupCancelled',
    'Backup was cancelled before it finished. Nothing was saved — run it again to take a ' +
      'complete snapshot.',
  ),
  wording('dataops.refused.backupNotWritten', 'The backup could not be written to disk: {{why}}'),
  wording(
    'dataops.refused.readCutShort',
    'The org stopped answering the read of {{apiName}} after {{number}} record(s), before it ' +
      'said the read was done: no snapshot was kept.',
  ),

  // What a cleanup cannot act on, and a scan has no reader for.
  wording(
    'dataops.refused.noGroupField',
    '{{apiName}} has no field {{field}} the org can group records by.',
  ),
  wording(
    'dataops.refused.articlesNotCleaned',
    'Salesforce deletes an article version only with its article, which a cleanup does not. ' +
      'Delete what the run that wrote it created (--remove), or delete the article in Knowledge.',
  ),
  wording('dataops.refused.detectorMissing', 'PII Detector not available.'),

  // What an org runs, and the field history of a masking or an erasure, not read.
  wording(
    'dataops.refused.orgUnreached',
    '{{name}} could not be reached as what it runs was read ({{why}}), so {{_}} was not started. ' +
      '{{_}} Check the network, then try again.',
  ),
  wording('dataops.refused.orgNotReached', 'the org could not be reached ({{why}})'),
  wording('dataops.history.unread', 'which fields its history tracks was not read: {{why}}'),
  wording('dataops.history.notRead', '{{apiName}} was not read: {{why}}'),
  wording('dataops.history.linesNotCounted', 'its lines were not counted: {{why}}'),
  wording('dataops.history.postsNotCounted', 'its posts were not counted: {{why}}'),
  wording(
    'dataops.history.postsCountStopped',
    'its posts were not counted to the end: the run stopped before.',
  ),
  // A request the page does not send: a window that kept its page through an update.
  wording('dataops.refused.invalidRequest', 'Invalid payload — {{why}}'),
];

/** What the object counts are said with, and whether an org's own alerts are among them. */
const PER_OBJECT = '({{_}}[|; its email alerts among them, as a Developer Edition counts them])';

const LISTS: WordingLists = {
  /** The emails past each daily limit. */
  sends: [
    wording(
      'dataops.refused.sendsSingle',
      `about {{number}} single [email|emails] ${PER_OBJECT}, {{max}} of {{of}} left today`,
    ),
    wording(
      'dataops.refused.sendsWorkflow',
      `about {{number}} workflow [email|emails] ${PER_OBJECT}, {{max}} of {{of}} left today`,
    ),
  ],
  /** What a user may not delete of what an act writes over. */
  kept: [
    wording('dataops.refused.keptHistory', 'the field history of what the run writes ({{names}})'),
    wording('dataops.refused.keptFeed', 'the posts of its feed ({{names}})'),
    wording(
      'dataops.refused.keptElsewhere',
      'what other records say of the person erased ({{names}})',
    ),
  ],
  /** What a user may not write, object by object. */
  denied: [
    wording(
      'dataops.refused.accessFields',
      "fields {{fields}} of '{{apiName}}' are not [createable|updateable]",
    ),
    wording(
      'dataops.refused.accessObject',
      "User lacks '[insert|update|upsert|delete]' permission on '{{apiName}}'",
    ),
  ],
};

/**
 * What a refusal of the DataOps page says, for a panel to say it in its own
 * language.
 *
 * @param text - The refusal as the extension wrote it.
 * @returns Its sentences in order, or nothing when a part of it is not known.
 */
export function dataOpsRefusalWords(text: string): SyncNoteWords[] | undefined {
  return wordsIn(text, REFUSALS, LISTS);
}

/** What a backup holds of an object it holds part of, as `shortfallSentence` says it. */
const SHORT: readonly Wording[] = [
  wording(
    'common.restoreEnded.shortNotFound',
    '{{object}} {{held}} of the {{of}} it listed (not found on disk)',
  ),
  wording('common.restoreEnded.shortNotReached', '{{object}} none (the backup stopped before it)'),
  wording('common.restoreEnded.shortCap', '{{object}} {{held}} of {{of}} (stopped at the cap)'),
  wording('common.restoreEnded.shortCapUncounted', '{{object}} {{held}} (stopped at the cap)'),
  wording('common.restoreEnded.shortFailure', '{{object}} {{held}} of {{of}} (the read failed)'),
  wording('common.restoreEnded.shortFailureUncounted', '{{object}} {{held}} (the read failed)'),
];

/**
 * What a backup that stopped short holds of its objects, one after the other.
 *
 * @param text - The list as the extension wrote it.
 * @returns Its objects in order, or nothing when one of them is not known.
 */
export function backupShortWords(text: string): SyncNoteWords[] | undefined {
  const each = text.split(', ').map((object) => wordsIn(object, SHORT));
  return each.every((words) => words !== undefined) ? each.flat() : undefined;
}

/** Each sentence the panel holds words for, as the extension writes it, with its keys. */
export function dataOpsRefusalWordings(): readonly Wording[] {
  return [...REFUSALS, ...SHORT, ...Object.values(LISTS).flat()];
}
