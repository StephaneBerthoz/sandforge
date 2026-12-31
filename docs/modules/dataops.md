# DataOps

Mask the personal data a copy brought from production, keep and restore the
values, find and erase one person's records, clean up the records nobody needs,
and empty objects or the whole org, from one page of five tabs in the order of
the work: **Masking**, **Backups**, **Personal data**, **Cleanup** and
**Emptying**. The page opens on Masking.

<!-- how-to:start: written by scripts/sync-module-howto.mjs from howTo.dataops in packages/webview/src/i18n/locales/en.json -->

## How to

1. Masking: pick a template, Preview, Apply with Keep the values first ticked, then Verify the masking.
2. Backups: each backup has Restore…, Export and Delete; Restore… names the org before it writes.
3. Personal data: find the fields that hold it, then one person's records to export or erase.
4. Cleanup: pick objects, Scan, then export or delete beside what it found, fill rates included.
5. Emptying: pick objects or the whole org, Simulate, then type the org's name to empty it.

**Tip:** From this org… drafts a template, a rule per personal field; Recognized personal fields (automatic) reads its rules from the org each run.

<!-- how-to:end -->

> **Status.** Masking, Backups (backup and restore), Personal data, Cleanup
> (with the fill counts Data Quality had) and Emptying are wired end to end.
> Each section below says what it does and where it stops.

## Quick Start

1. Navigate to **DataOps** from the sidebar, and pick the org in the list at the top
   of the page: the one the status bar and the other panels follow
2. The page opens on **Masking**. The **Backups** tab carries the count of the
   org's backups on this machine, a set of slices counted once; each backup
   says there whether it is partial or failed
3. Use the tab bar to switch between Masking, Backups, Personal data, Cleanup and
   Emptying. A navigation that names a tab opens on it: Forge's **Empty these
   objects first** and Quick Sync's refusal open Emptying with the objects
   picked, **Empty objects** brought into view and given the focus; one that
   names objects to mask (Back into service, after a refresh) opens Masking on
   the template that masks them, and says which it does not. A tab, or the org,
   can be changed while an erasure, a delete or an emptying runs: back on its
   tab and its org, the run is there with its Stop, then its result
4. Before masking, leave **Keep the values first, so Restore can put them back** ticked in
   Apply's confirmation, or start with a backup: without either, the mask cannot be undone.
   An object holding more records than one backup does is masked in slices, each backed up
   just before it is masked, once **Mask in slices** is ticked there too
   ([Masking in slices](#masking-in-slices))

## Features

### Backups

**Create backup**, beside the template on the Masking tab, takes a copy of the
objects a masking run writes over. The **Backups** tab lists every backup of
the org on this machine, one list, each backup with **Restore…**, **Export**
and **Delete**. The save box of **Export** opens in your home folder, not in
the project's: the file holds the records of the org, and a project's folder
is often shared:

- The objects follow the templates: a backup reads the objects the template
  picked on the Masking tab masks or, with none picked, every object a
  listed template masks -- Contact, Lead, Account, Opportunity and Case for
  the templates that ship, Task and Event too since 1.96.0 for the automatic
  one -- as a masking run of them plans them in the org:
  Account too for a template that masks contacts, in an org with person
  accounts. Create backup names them before the click. Each is
  read whole, every field, page after page -- 2,000 records a page on a
  sandbox, 500 on production or a Developer Edition -- up to a cap of
  records per object, `sandforge.backup.maxRecordsPerObject` (50,000 unless
  you set it, from 100 to 1,000,000). There is no object picker and no
  incremental mode -- each backup is a new copy
- Knowledge articles (`Knowledge__kav`), which a template of your own masks, are
  read a status at a time -- drafts, published, archived -- in an org that reads
  their versions no other way, as a scratch org does; their backup, their count
  and their masking ended there on Salesforce's refusal of the read. A masking
  counts them all in its dry run, and sends them all: a version Salesforce does
  not let be edited, as it may a published or an archived one, stays as it was,
  counted among the records refused with the reason
- **Back up in slices.** When an object Create backup reads holds more records than
  one backup does -- the masking check of the template picked plans it in
  more than one slice, or the latest backup of it stopped at the cap --
  Create backup offers **Back up in slices**, unticked. Ticked, **Create backup** backs
  up each object in slices of the cap's records, consecutive by `Id`, each
  slice a backup of its own: an object past the cap, or past 1,000,000, is
  held whole, up to 2,000 slices. The slices make a set, listed on one row
  on the Backups tab, restored whole or a slice at a time, and deleted whole
  (see [Restoring and keeping a set](#restoring-and-keeping-a-set)). A slice
  the org will not read in time (`QUERY_TIMEOUT`, `OPERATION_TOO_LARGE`) is
  read again halved, three times at most and never under 100 records; past
  that, past 2,000 slices, or on any other failure, the backup stops there. A backup in slices stopped part way --
  that, or a cancel -- keeps the slices it took, says so, and holds part of
  its objects; it is not resumed: take another. The panel offers no filter:
  `sandforge backup` holds an object to one with `--where <Object>:<clause>`
  ([In slices from the command line](#in-slices-from-the-command-line))
- A classic encrypted field (`encryptedstring`) is not kept when the user
  SandForge connects as lacks View Encrypted Data, which the API answers
  masked: the Backups tab names it per object, of a backup and of a set of
  slices, and so do the log, `sandforge backup`, its `--list` and a pipeline
  step's summary; `--json` answers it as `notKept`, per object. When the org
  would not say whether that user has the permission, the field is not kept
  either, and each of them gives the org's words (`encryptedUnread` in
  `--json`): take the backup again once it answers. A restore leaves it as the
  org holds it. Kept, the mask was written back over the real value
- The content of a file is not kept: `Attachment.Body`, `Document.Body`,
  `ContentVersion.VersionData` and any other field whose describe type is
  `base64`, which a query answers as the address to download it from. The rest
  of the record is. It is named in the same places, among `notKept` and, in
  `--json`, on its own as `fileContents`. A restore leaves it as the org holds
  it, from a backup taken before that holds the address too. To keep the files
  themselves, ask Salesforce for them: Data Export, in Setup, with its
  attachments and files included
- A backup of tasks or events holds the ones the org has archived too, which
  a plain query leaves out, and never those in the recycle bin. How many it
  holds is said in the log, on the Backups tab, by `sandforge backup` and by
  `--list`, and `--json` answers it as `archived`, per object. It reads them
  once every live one is held, so the per-object cap leaves out archived rows
  before a live one. A restore reads them the same way and writes back the
  ones changed since
- A backup holds what the user SandForge connects as sees. Once it holds its
  rows, it asks the org, in one request more, whether that user has View All
  Data; without it, the backup says "the user SandForge reads <org> as has no
  View All Data: what that user cannot see is neither counted nor copied" --
  in the log, on the command line, in a pipeline step's summary -- and keeps
  the mark with it, or with its set of slices, whose requests count it: the
  Backups tab and `sandforge backup --list` say it holds what that user could
  see. `--json` answers `readAs`: `{"viewAllData": false}`,
  `{"viewAllData": true}` for a user who sees every record, or
  `{"unread": "<why>"}` when the org would not say, said as permissions not
  read. It is never a refusal: the backup goes on
- Each page is written to disk before the next is read, one record to a
  line, so a backup holds one page in memory whatever the object's size
- An object of hundreds of fields, too many for one query, is read in
  groups of columns merged by `Id`, each group naming the record's
  `SystemModstamp` when the object has one: a record saved between two
  groups is read again, and one deleted between them is left out, so no
  record is kept with the values of two saves
- Every backup is written to extension storage with per-object record counts,
  the records each object held when it was read, and the org id the org
  answered with, and listed newest-first on the Backups tab
- What a backup cut short left on disk is deleted a day later, by the list
  that began it: each VS Code profile keeps its own list, and so does the
  command line, which `sandforge pipeline` shares with `sandforge backup`,
  `dataops` and `sync`. Up to 1.95.0, a second profile or a pipeline deleted
  backups its own list did not name. Before you delete a VS Code profile,
  delete its backups on the Backups tab: its list goes with it, and their
  files would stay
- `sandforge backup --list` says of a backup, or of a set of slices, what is
  "no longer on this machine", and whether a restore still puts back the rest
  or there is nothing left to put back (`recordsGone`, `slicesGone` and
  `nothingLeft` with `--json`). `sandforge dataops copies` says the same of
  each copy, over the line that deletes it
- VS Code lists a backup in the windows of every host it opens -- this
  computer, WSL, an SSH host, a container -- and keeps its records on the host
  where it was taken. The Backups tab says of a backup, or of a set, what is
  not on this host, by object or by slice. With none of it here, **Restore…**
  and **Export** are off: a window on the host where it was taken restores it.
  Deleted from another host, it leaves the list of them all, its records stay
  where they are, and the question says so. The retention of a window takes it
  off that list too: its records then go the next time a window opens on the
  host that holds them, within 90 days. A folder that cannot be read says
  nothing: not known is not gone
- A backup that reached the cap on an object says so on the Backups tab and
  in Apply's restore check, per object: the records it read,
  the records the object held, and that it stopped at the cap. A restore of
  it brings back those records only. Of an object past 1,000,000 records,
  which no backup holds whole, the tab names **Back up in slices** instead
  of the setting
- **Create backup** sits beside the template on the Masking tab, where the
  template picked chooses what it reads
- A backup is listed in Live Operations while it reads, and Create backup
  offers **Stop the run** meanwhile. It stops between two pages when either
  cancels it, the window closes or the extension deactivates, and what it
  wrote is deleted, so a stopped run leaves no half-saved backup -- run it
  again for a complete one. A backup in slices keeps the slices it took
  before the cancel, as said above
- A backup whose read the org fails part-way keeps the records it read,
  listed as failed and partial with the object it stopped on and each object
  it never reached, which it holds none of -- the Backups tab and
  a restore's warning name them -- and says so; one the disk could not take a
  page of keeps nothing
- A backup holds the records' values unencrypted, personal data among them,
  in files only your user can read. It is kept until ten newer ones of the org
  push it out (`sandforge.backup.maxCount`), or for
  `sandforge.backup.maxAgeDays` days, 30 unless you set it (0 keeps them),
  deleted as SandForge starts and after each backup. The ten are counted under
  each alias a command line gave the org, and leave out the backups of the org
  that name reached before, a sandbox refreshed since, which only their age
  deletes. A Sync run keeps here,
  listed as a backup of the org it wrote to, the values it wrote over, which
  removing the run gives back: only their age deletes those, and the run's card
  says until when. `sandforge backup` and `sandforge dataops` apply the same
  retention as they start, `--max-age-days` setting it (0 keeps them all), and
  name on stderr each backup they delete, a Sync run's said as the run's; a
  `--dry-run` of `sandforge dataops` leaves the store as it is, and names those
  a run would first delete. A backup taken before that setting existed is kept
  until you delete it: the retention counts from the first start that had it, so
  an upgrade never takes a backup away.
  A backup that a masking which stopped reads to go on is left whatever its age
  and its number, until that masking is resumed to its end or given up: the
  Backups tab says so on it, and the command lines name it as they start, with
  the line that carries the masking on and the one that gives it up. Its
  deletion says what that costs, and waits for a box of its own
  (`BACKUP_AWAITED`); `sandforge backup --delete` is refused, exit `1`, with
  those lines, without `--accept-waiting-masking`. While the masking still
  writes, nothing deletes it. The Backups tab deletes one, or every
  backup of the org; disconnecting an org asks whether its backups go with it,
  and an erasure, or a masking verified with no value left, offers to delete
  those taken before it, with the checkpoints
  ([What this machine keeps of an org](#what-this-machine-keeps-of-an-org)).
  A set of slices is never one of the ten: it goes whole, its age counted
  from when it last moved, and a slice is never deleted alone (see
  [Restoring and keeping a set](#restoring-and-keeping-a-set))

### Restore

> **Wired since v1.18.0.** The tab sends `dataops:rollback`, the backup list it
> reads is populated, and the CRUD/FLS gate that used to refuse every restore
> now answers field by field. Before 1.18.0 the button reached the backend and
> the backend said no, on every object, every time.

Restore data from a previously saved backup:

- Browse available backups on the Backups tab with timestamps, record counts
  and the objects each holds, newest first
- Restore a backup to the current org with **Restore…** on its row. It asks
  first, writing nothing until **Restore into _org_**: the question names the
  org, each object of the backup with its records, and that the rows changed
  since the backup get its values back, whoever changed them — of a Sync run's
  backup, that the records changed since the run are left as they are. How it
  writes is asked there too, each box unticked as the question opens: **Write
  every row of the backup back**, and of a Sync run's backup **Also restore
  the records changed or deleted since the run**
- A record someone changed while a masking waited for the connection to come
  back -- the masking says it left it, under `CHANGED_SINCE_SENT` or
  `MAY_BE_WRITTEN_THEN_CHANGED`, or masked it before they changed another
  field -- is left as it is by the restore of that masking's backup, or of its
  set of slices, whoever changed it, the user the masking writes as included.
  The restore counts and names it (`keptChanged`, with `whileMasking` and
  `recordIds`, in `--json`) and is partial (exit code 3). The box **Also restore
  the records someone changed while the masking was writing**, or
  `--include-changed`, puts it back too, and the restores after that one with
  the rest. Once a resume masked it after all, it goes back with the rest, each
  field to what they had written there
- A restore puts the whole backup back: there is no choice of records, objects
  or moment in time, only of which backup -- of a set of slices, of every
  slice or one of them (see
  [Restoring and keeping a set](#restoring-and-keeping-a-set))
- The backup a Sync run kept of the records it wrote over is listed here too,
  marked as the run's and saying that removing the run in Sync puts the values
  back as well. Restored from here, a record the run's calls kept in more than
  one line is written once, each field as the run first found it; and, as the
  run's removal does, a record changed since the run — modified after its last
  write, by the org's clock as it stood when the run wrote; or, while it was
  still writing, by someone else, or by hand in a pause of a Real-Time session —
  or deleted since is left as it is, and counted per object with the result, unless **Also
  restore the records changed or deleted since the run** is ticked in the
  restore's question. A record someone changes while the restore runs is left
  and counted with them: the org refuses its write, alone, once it is dated
  later than the restore's last read of it. One the restore itself signs, by
  bringing back a record that hangs from it, is asked of the org right before
  that call: what a colleague typed in it stays too, but for an edit saved in
  the second or so between the two. `sandforge backup --restore`
  and `sandforge dataops anonymize --restore` leave them as they are too, and
  end on exit code 3, unless
  `--include-changed` is given, as the run's own `sandforge sync --remove
  --include-changed` gives them back. Its delete question says that removing
  the run will no longer put these values back. While the org may still be
  writing these records for the run -- killed during a Bulk API job that runs
  on, or cut off from a call less than ten minutes old --, the restore is
  refused before it writes (`RESTORE_CALL_UNDERWAY`), and says the job to wait
  for or when to ask again, that date under `retryAt` with `--json`: that call
  would write over the restored values. What
  an update of the run that got no answer wrote in the ten minutes after it is
  the run's, not a change since: it is put back, and the result says how many
  records were read so. A run no longer kept on this machine has no known last
  write: every record of its backup reads as changed since. One kept here whose
  file does not read, or the file of what its removals did, is not taken for
  gone: the restore is refused before it writes (`RUN_UNREAD`, exit 1 from the
  command line), and names the file and [what to do of
  it](../faq.md#sandforge-says-a-file-it-kept-does-not-read)

What a restore does, in order:

- Refuses a backup taken from a different org than the one selected
- Refuses, before it asks anything, a backup or a set none of whose records is
  here (`BACKUP_RECORDS_GONE`): `sandforge backup --restore` and `sandforge
  dataops anonymize --restore` end on exit 1 with the line that takes it off
  the list, and the Backups tab with the window that can restore it. Up to
  1.95.0 it asked its question, wrote nothing and said "Rollback completed: 0
  records restored". One that lost only some of its records puts back the
  others, and says which it did not. When the slices a restore would put back
  are gone and others of the set are here, the refusal names those, with the
  `--slice` that puts them back, or back again, and gives no line that
  deletes the set: it would delete them with it
- Refuses, before it reads the org any further and writes anything, a backup
  or a set kept before a subject erasure DataOps made on this machine of an
  object the restore writes (`RESTORE_PREDATES_ERASURE`): the backup still
  holds the person, and the restore would bring them back from the recycle
  bin with their values. A person account is erased through its account, so
  an erasure of accounts holds a restore of contacts too. The restore's
  question says it under **Erased since this backup**, the objects and when,
  and waits until **Bring back the people erased since** is ticked. The box
  answers for the list above it alone: a person erased after that list was
  read refuses the restore too. The question then opens again by itself, as
  you had answered it, on the new list, its box unticked, and says that
  nothing was written; the tab keeps the refusal. One that ends while the
  question is open unticks the box, which says why. `sandforge backup --restore` and
  `sandforge dataops anonymize --restore` refuse such a backup, exit 1,
  unless `--accept-erased` is given, which answers for every erasure ended by
  the time the command starts. The erasure counts
  when it ended after the backup was kept, both on this machine's clock --
  an erasure that ended while a backup still read may fall on either side --,
  and one made from another machine is not known here. A checkpoint's rewind,
  the undo of a rewind and the replay of a checkpoint into another org keep
  the same rule (see the Checkpoint module)
- Refuses, before it writes anything, while the org may still be masking
  records the backup holds (`RESTORE_CALL_UNDERWAY`, exit 1 from `sandforge
  backup --restore` and `sandforge dataops anonymize --restore`): a masking
  killed, or cut off, during a write leaves the org to go on with it, and that
  write would mask the restored values again. Ten minutes at most: the refusal
  says how many records and from when to ask again (`retryAt` under `--json`,
  beside its code), and there is none once the
  org holds what the write sent. It holds for a masking given up, resumed or in
  slices too, and for a restore killed, or cut off, as it put records back: the
  next one waits for it. So it does for a call that a Sync, a Seed run, a clone,
  an Autopilot copy, a load, an emptying, a rewind, the undo of either, a
  cleanup, an erasure, the deletion of what a run wrote or, in a backup that
  holds users, a run of `sandforge users` left without an answer
  over an object the backup holds: the refusal names the run. Before each write, they note it in a file of `calls-out/`,
  in the folder `SANDFORGE_JOURNAL_DIR` names (`~/.sandforge` by default),
  which goes once the org has answered: the object and how many records, and for a
  masking or a restore the `Id` of each record, the fields, a digest of the
  values sent; the same for an update of an emptying, a cleanup, an erasure, an
  undo or the deletion of what a run wrote, and the `Id`s alone for their
  deletes and what they bring back; no value. Where the values are ones people
  typed, a restore's or an undo's, the digest is made under a key that file does
  not hold ([where](../faq.md#what-does-sandforge-keep-on-my-machine)). The editor and the command line keep
  their notes in that one folder, so a restore asked of one waits for a masking
  killed in the other; what another machine sent is not known here. A Bulk API
  job is read by its `Id`: one the org says it does not hold is waited for only
  until it is priced to have ended; one the org would not let be read, until you
  say it has ended. Look it up under **Setup › Bulk Data Load Jobs**, then press
  **Ended: restore again** under the refusal, or add `--accept-unread-job <id>`,
  which the refusal names (`unreadJobs` under `--json`), to either command. It is
  kept on this machine, in `jobs-settled/`, for a rewind and its undo too
- Passes through Production Guard like every other write path: a blocked
  operation stops, and a write to a production org asks first
- Asks before writing when the org now answers with another org id than the
  one the backup recorded, as a sandbox does once refreshed: the records the
  backup saved belonged to the org it was, and the restore cannot put them
  back. Declined, nothing is written, and the page says that the org was
  refreshed or replaced since, and that restoring again and choosing _Restore
  anyway_ accepts it. A backup that recorded no org id is restored without the
  question
- Forgets, before it puts back a record a masking of whole objects had
  handled, where that masking stopped: a resume would read on past it, and
  leave it unmasked. The result says so, no Resume is offered any more, and
  the next run of the template masks every record. A masking that has still
  to reach every record put back keeps its place, and its resume masks them;
  so does one that masks none of the fields put back.
  A masking in slices left open keeps its place too, and its resume masks
  again the records put back: see
  [Restoring and keeping a set](#restoring-and-keeping-a-set)
- Brings back from the recycle bin the records of the backup deleted since it
  was taken, so they return with their `Id` and what pointed at them, parents
  first whatever the order of the backup: a contact deleted with its account
  comes back with the account alone, and the task of an email with the email. A record no longer in the recycle bin
  cannot, and is reported as refused. The result counts those that came
  back apart from the rows it wrote -- on the Backups tab, in a notification,
  in the line the command prints, `totalBroughtBack` in `--json`,
  `broughtBack` in the audit trail --: one that came back as the backup holds
  it needs no write, and is among the unchanged too; one written over is among
  the rows restored too, and the message says how many. One that came back with
  its parent counts when the backup holds it; the rest, such as the tasks of a
  contact backed up alone, does not. A masking left stopped is told of both,
  and masks them again
  ([Told of what comes back](#told-of-what-comes-back)). Those of a slice the
  restore leaves out count too: the slice of the accounts put back alone brings
  back their contacts of another slice, looked for in the recycle bin once an
  account came back from it. **At least** before
  the number -- `broughtBackAtLeast` in `--json` and among the details of the
  audit entry -- says that the restore was stopped, or a read refused, before
  it could look for them all
- Reads the org's values of each batch of 200, by `Id` and with the fields it
  would write, and upserts on `Id` only the rows where one of them differs from
  the backup; the others are counted as unchanged, and the result says how
  many. A row the org no longer holds goes too, and its answer says what became
  of it; a batch whose values cannot be read is written whole. **Write every
  row of the backup back** in the restore's question, or `--rewrite-all` with
  `sandforge backup --restore`, upserts every row, the unchanged ones included
- Reads again, by `Id` and with the fields it wrote, each batch of rows the
  org said it saved: a before-save Flow, an Apex trigger or a workflow field
  update answers success and holds another value. A row the org holds
  otherwise is not counted as restored: the result names it per object with
  the fields that differ, never a value, says the likely cause, and the
  restore is partial -- `notHeld` in the answer and in `--json`, exit code 3
  with `sandforge backup --restore` and `sandforge dataops anonymize --restore`. A batch
  that cannot be read again is said in the log, its rows not proven. One
  request more per batch of 200. **An encrypted field that the user SandForge
  connects as reads masked**, without View Encrypted Data, is written and
  cannot be read back: the org answers its mask whatever it holds. The result
  counts its rows as restored and names them apart, "written, not read back"
  -- `notReadBack` in the answer and in `--json`, exit code 0 when nothing else
  is wrong --, and the masking it reverses is not lifted, as nothing proves
  it. Restored by a user with that permission, the same backup proves it
- Puts back the other fields of a record when the org refuses one of its
  values: a contact of Salesforce's own sample data holds an address Salesforce
  itself refuses to write (`INVALID_EMAIL_ADDRESS`), and a picklist value may
  have been deactivated since. The record is sent again without each field the
  org names, up to the one it takes, and keeps what that field holds now, a
  masked address after a masking. The result names the field, the org's reason
  and the records by their Id -- `valuesRefused` in the answer and in `--json`,
  whose lists hold 200 Ids of each, the log every one --, and the restore is
  partial, exit code 3. The same restore again writes nothing more, and names
  them again: give the field a value the org takes by hand, the backup keeps the
  one from before. A row refused for anything else is counted as refused, and
  the command line gives the Id of the first ones with why (`errors` in
  `--json`). The masking then counts for that field alone, `refused` under
  `maskingCounts`: a rewind, an undo or a replay asks about it as about a field
  no longer written, below. A slice of a set put back so counts as put back, and
  is listed with the field (`restoredBut` in `--json`): a restore of the set
  takes it up again, and puts it back whole once the org takes that value
- Puts the prices that use the standard price (`UseStandardPrice`) back after
  the others, and at the amount the org holds the standard price of their
  product at by then: Salesforce takes no other for them. A backup that holds
  both puts both back as they were. Where the standard price is not in the
  backup and has another amount since, the price keeps that one and its other
  fields go back: `valuesRefused` names its `UnitPrice`, with `leftOut:
  "standardPrice"` under `--json`, and the restore is partial, exit code 3.
  Give the standard price the amount of the backup, then run the same restore:
  the price takes it. Where the org would not let its standard prices be read,
  a line of the log says so, and each price goes at the amount of the backup
- Lifts the masking it reverses, once it proved it: a checkpoint read
  before that masking is rewound to, a rewind undone and a checkpoint
  replayed without a question about it. Proved means every row the masking
  wrote over put back, with every field it masked, each read again as the
  backup holds it: the values it held last, of a record someone changed before
  it was masked. A set may be put back a few slices at a time: with the last
  of them, the slices put back before are read again, one request or two per
  200 records and for each group of fields of a wide object. The snapshot of a
  run stopped or killed gives back what its resumes masked too, all of them
  held to the records it holds; a resume made before 1.96.0 did not say so,
  and counts on. The result says **lifted** in its message,
  `maskingLifted: true` in `--json`. It says `false` when all of the backup is
  back and the masking counts on, and why, beside the fields that still count
  (`maskingCounts` in `--json`), when it knows why: a record of a slice put
  back before that someone or an automation changed since, or that could not
  be read again (`slicesBefore`) -- `--restore <set> --rewrite-all`, or
  **Write every row of the backup back**, then puts the set back whole --; what
  the restore wrote itself and could not all read back (`unproven`), which the
  same line proves once it can be read; an encrypted field its user reads masked
  (`readMasked`), which takes View Encrypted Data first; a value the org
  refused (`refused`), in this restore or in the slices put back before, whose
  records the message then names; or a field the org lets no one write any more, a formula
  since for one, which the restore left out (`leftOut`). No restore puts these
  two back: their box, or `--accept-unmask`, lets the rewind, the undo or the
  replay go, as it does for those records. A rewind then asks of the fields a record of the org holds
  otherwise than the checkpoint and may have been masked in, and of no
  other: see [Masked since this checkpoint](checkpoint.md#the-preview)
- Says, under its result, why the org refused the records it refused: per
  object, each reason once, with how many records it refused, an example in the
  org's words and what to do about it (`refusals` in `--json`)
- Counts apart, in its message, on the page and in `--json`
  (`changedMeanwhile`, `changedMeanwhileIds`), the records it left as someone
  changed them while the call that puts them back waited for the connection
  to come back: the org refused nothing of them, and the same restore, run
  again, puts the backup's values over what was typed then
- Has a lifted masking count again, before it writes, when what goes back was
  read while that masking held, and so has the masked values: a backup or the
  snapshot of another run, for the fields it puts back; a slice of the
  masking's own set put back alone, until the set is put back whole again. A
  rewind to a checkpoint read then does it too, as do the undo of a rewind made
  then and the removal of a Sync run made then, each for every masked field of
  its objects. A field a person account shares with its contact counts under
  both names. A checkpoint read while the masking held is still rewound to, and
  replayed, without a question about it. What another machine or another tool
  writes back is not known here
- Reports progress per object, reading the backup 200 records at a time:
  backups taken before records went one to a line, and those kept in extension
  state before files, are read as they were written
- Says, with its result, when the backup held only part of an object -- the
  cap, a read that failed, a file no longer all there -- and that the rest of
  the object was left as it is: per object, how many records it held, of how
  many, and why (`shortfall` in `--json`)
- Says, with its result, what the active duplicate rules of the objects it
  put back wrote during it for the records it wrote, and keeps it, as a
  masking does (see [Masking](#masking)): a restore writes back the values
  a rule matches on. The page warns when they wrote something or it could not
  be read, and `--json` carries it under `duplicates`
- Says, when the org or the network ends it before its last batch, how many
  records of each object it had written back by then, in its error and in the
  audit trail: the same restore, run again, writes back the rest, as it writes
  only what differs from the backup
- Drops the fields _nobody_ may write — a backup reads every field of its
  objects, so it always carries `CreatedDate`, `SystemModstamp` and friends —
  and logs which ones it dropped
- Leaves as the org holds them the fields Salesforce takes only on a new
  record -- a lead's `IsConverted`, the product of an opportunity's line, the
  campaign of a member -- and logs which ones: sent back, one of them refuses
  the whole row
- Leaves as the org holds it a field the user SandForge connects as may not
  write, and puts back the rest of the record. Salesforce sets some of them
  itself -- a case's `ClosedDate`, an opportunity's `ExpectedRevenue`, a
  campaign's counts, an order's `TotalAmount` --, others are closed to that
  user by their rights, and the org answers the same of both: so each is read
  again once the restore has written the rest, where Salesforce may have set it
  anew from what came back. A record that then holds the backup's value asks
  for nothing. Any other is named with the field, why and its Id, under
  `valuesRefused` with a `leftOut` code (`notWritable`, `notInOrg` for a field
  the org no longer shows, `notCompared` when it could not be read), and the
  restore is partial, exit code 3: the backup keeps the value, and the same
  restore puts it back once that user has edit access to a field people fill
  in -- of a Sync run's backup, one that includes the records changed since the
  run, as those it wrote read as changed. A restore stopped or cut off before it
  compared these fields names them in its message, as neither written nor
  compared: the same restore, run to its end, compares them. A slice of a set
  counts as put back but for them (`restoredBut` in `--json`) until then, and
  the next restore of the set takes it up again. A backup names these fields as
  it ends (`notWritable`, for each object), and so does what the **Masking** tab
  says a restore can bring back. The restore is refused, `CRUD_FLS_DENIED`,
  before it writes anything, only when the user may not write an object of the
  backup at all, or none of the fields it holds

A restore is listed in Live Operations while it writes, and the Backups tab
offers **Stop the run** meanwhile. It stops between two batches when it is
cancelled — from either, by Ctrl-C at `sandforge dataops --restore`, or as the
window closes — as a masking run does: the records it put back before are counted,
with those the org had refused, the audit trail records it cancelled with them, and the same restore run
again puts back the rest, writing only the rows that do not hold the backup's
values yet.

### Masking

The **Masking** tab masks sensitive data using the built-in masking templates,
or templates of your own, **Create backup** beside the template (see
[Backups](#backups)). Opened with objects to mask -- by Back into service,
after a refresh copied production's data -- it picks the template that masks
them all with the fewest other objects, else the one that masks the most of
them, says the objects asked, and names those the template picked does not
mask:

- Browse anonymization templates from the template library; each rule is
  listed by the `Object.Field` it masks and its method
- Apply a template to replace PII with realistic but fake data
- At the end of a run, the tab says how many records of which org it went
  through, and how many of them keep their original values, if any. The
  records the org refused are counted apart, and under each object their
  reasons, each once with how many records it refused, an example in the org's
  words and what to do about it (`refusals` in `--json`). When the org refused
  every record, the tab says that nothing was written, and offers no
  restore and no verification: there is nothing to put back or to check
  (`wroteNothing` in `--json`). Of the backup taken first, it says that
  Resume needs it, or, when no run is left to resume, as past 2,000 refused
  records, that you can delete it. The command line then gives no line that
  restores the snapshot, which holds what the org holds
- **Every record.** A run counts each object's records first
  (`SELECT COUNT()`), then masks them a page at a time, in `Id` order: 2,000
  records a page on a sandbox, 500 on production, each page written back in
  batches of 200 before the next is read. An object of any size is masked
  whole, and the progress counts records against what the counts said. The
  counts come before Production Guard is asked, so its confirmation says how
  many records the run writes over, and a sandbox run past 50,000 records is
  logged with the guard's volume warning. A backup holds at most its cap of
  records per object (see Backups), so on a larger object it cannot bring back
  every record a run masks: the restore check marks, per object, a backup
  that stopped at the cap or on a failed read and names the setting that
  raises the cap. Of a backup taken under a condition, as a pipeline's step
  with a filter takes one, it gives the rows and the condition, without the
  values it compares with: `8, under a condition (Company LIKE '…')`. Where
  another backup, or a backup in slices, brings back more of an object
  than the latest, it names that one and its date, but for the snapshot of a masking by
  another template, which keeps the fields that one masks. What the latest
  holds may not be what the masking writes over: rows of another condition than
  the masking's, rows read before a backup stopped short of the end of an
  object the masking takes some rows of, or the fields another template masks.
  The check says of which objects, counts none of those rows as held, and names
  the backup that does hold rows and fields to mask for certain, even fewer.
  Apply's confirmation, with **Keep the values first** unticked, names per
  object the records no backup on this machine holds for certain:
  `Lead: 12 records`, or `Lead: up to 20 records` where the latest may hold
  some of them. An object holding more records than one backup
  does is planned there in slices, which keep a backup of every record a run
  masks (see
  [Masking in slices](#masking-in-slices))
- **The restore check follows what you do.** **What a restore can bring back**
  is counted again, one `SELECT COUNT()` or two per object the template masks,
  as opening the tab counts it, once a backup, a restore, a masking or an
  erasure ends, or backups are deleted; and once a run of another page or of a
  schedule ends -- when the panel is next shown, if it was hidden. What another
  VS Code window did is seen on the way back to the panel: the backups are
  listed again, and where the last masking stopped is read again, which asks
  the org nothing; the counts are made again only if either changed. When the
  run to resume ended elsewhere while the question of **Resume** was open, the
  question closes and the tab says why: confirmed, it masked every record again
- **Archived tasks and events.** Salesforce archives activities by their age
  and leaves them out of a report, a list and a plain query. A run whose rules
  mask `Task` or `Event` masks them too, with the others: it reads them through
  the API's `queryAll`, keeps their values first as it does the rest, and a
  restore and a verification read them back. The restore check, the command
  line's dry run and a pipeline's simulation say how many there are before
  anything is written. Records in the recycle bin are left as they are, and one
  the org refuses to update is counted as refused. A backup you take yourself
  holds them too (see [Backups](#backups))
- **Copies of an event.** Salesforce keeps a copy of an event in the calendar
  of each user it invites, writes the event's values over it, and takes no
  other edit of one than its reminder. A run whose rules mask `Event` writes
  the event and leaves its copies to Salesforce. The restore check, the command
  line's dry run and a pipeline's simulation say how many there are, the result
  counts them, per object, with the records it had nothing to write to
  (`nothingToMask`, and `copies` beside it) and says how many they are, and a
  verification reads them too: a copy that kept its value is a value left. A
  restore writes the events and says the copies it left the same way. Once the
  events are written, the run reads the copies again: one that still holds a
  value to mask is counted as not masked (`copiesLeft`, with its Id), and the
  run ends partial. A filter does that when it takes a copy and leaves its
  event out, as `OwnerId` does with the calendar of one invited user: mask the
  event itself, or widen the filter. The dry run says so when the run has a
  filter; which copies it would be is not known before. A copy that could not
  be read again, or that a run read before it was stopped, counts as not masked
  too (`copiesNotRead`): verify the masking, or mask the events again
- **What a run reads and writes.** It reads the `Id` and the fields the
  template names. It writes those fields where they hold a value, and nothing
  else of the record: an empty field stays empty rather than being given a
  made-up value, and a record none of whose named fields holds anything is not
  written at all. A text Redact found nothing to replace in is not written
  either
- **What someone writes while it runs.** A text to redact that someone rewrites
  between the run's read of it and its write is not lost: the org refuses that
  write, and the run reads the text again, keeps it with the backup, and
  redacts what it says now, in slices, and resumed, too; **Restore…** gives
  that text back, not the one before it, and both results say so (below). It
  takes one request for the org's clock, and, for the rows someone changed, a
  read and an update more of each call. Every other method replaces the value
  whatever the field holds: one typed in the seconds between the run's read of
  a page, 2,000 records in a sandbox, and its write is masked with the rest, as
  asked, and is not kept
- **What someone typed since the backup.** Between a masking that stopped and
  its resume, hours or days go by, and people correct records the run had still
  to mask. Before it writes over a record, the run compares it with its backup:
  the values it holds then, when someone changed them, are kept with that
  backup, and the record is masked with the rest. **Restore…** gives those back,
  the last ones typed, and the first values of every other field; both
  results say of how many records (`changedSince` in `--json`), the restore's of
  those that hold them again: one the org refuses is not counted. It holds for a
  record the org had refused, one of a call whose answer never came, one put
  back since, one past where the run stopped, and in slices. A run that never
  stopped keeps so, too, what is typed between its backup and its read of the
  page; one in slices asks the org, before each page of a slice, for the
  records changed since that slice was backed up. What the
  run had sent itself is told apart, and never kept as typed. A masking stopped
  by a version before 1.96.0 kept nothing of what it had sent on the records the
  org refused: once resumed, what differs on one of those is in doubt, as below.
  Where the org runs a flow, a trigger, a process or a workflow rule, one can
  put a masked value on another record, and whoever saves that record next is
  the last author of all of it. So each field is judged by itself: a value the
  run sent, whatever the record, or one that shows it was made up -- stars, an
  address at `example.invalid`, a number kept for fiction, a name of the lists
  -- is in doubt, whoever changed the record last. So is any value the user the
  run writes as left while a run was writing, or while the org will not say who
  did. It is kept with the backup too, but **Restore…** gives that field its
  first value back, and what a colleague typed in the others, and says so
  (`changedUnsure`, and `unsure` of a restore); an export of the backup lists
  both, under `changedSince`. To tell them after a stop, the run notes beside
  the backup digests of what it sends, never a value. The fields another masking
  of the object wrote since are in doubt too, and every one where the org runs
  something. One request more, for each page of records changed so, asks who
  changed them, where such automation runs, or the run masks person accounts as
  contacts too. When this machine cannot write its store, the
  run stops before it writes over them
- **Keep the values first.** Apply's confirmation offers **Keep the values
  first, so Restore can put them back**, ticked unless you untick it, as the
  command line always does: before its first write, the run takes a backup of
  the fields it masks, held to the records it masks, listed with the backups.
  It writes nothing unless that backup was read whole. An
  object holding more records than the cap is masked in slices once the
  confirmation's **Mask in slices** box is ticked too, each slice backed up
  just before it is masked (see [Masking in slices](#masking-in-slices));
  asked without slices, such a run is refused before Production Guard is
  asked, `SNAPSHOT_NOT_TAKEN`, nothing masked, and the tab names the box. A
  backup that cannot be taken refuses the run too, under the same code,
  nothing masked, and the tab says how to mask without one. So does an
  encrypted field the connected user reads masked, `XXXXX1234`, without the
  **View Encrypted Data** permission: the backup would keep the mask as the
  value, and a restore would write it over the field. The refusal names the
  field, and the tab says it without the slices, refused as well: give that
  user the permission, or untick the box. When the org would not say whether
  the user holds it, the refusal says that instead, with the org's reason:
  apply again once it answers. A record that backup holds no copy of -- created
  between the backup and the end of the run, or come under the filter before the
  run's own read of the object -- is left as it is, since no restore could give
  its values back: the run ends partial, exit code 3 on the command line, and
  says how many per object (`notInSnapshot`, their first 2,000 Ids in
  `notInSnapshotIds`, in its `--json`). Apply again to mask them: the new run
  masks every record of the objects again, not these alone, and takes a backup
  of its own.
- **Records created while it runs.** A run reads each object once, a page at a
  time in Id order, and does not go back. As it ends, it reads each object once
  more, by Id alone and under its filter, for the records created since an hour
  before it began, by the org's clock: one request for up to 2,000 of them,
  those it read included. The hour is for a load or a trigger already at work
  as the run began: the org dates a record as it is inserted, and shows it only
  once that work is done. Where one came too late, what the page holds is read
  too, one request more: a record whose masked fields are all empty, or hold
  only what a masking writes, has nothing left to mask and is not counted. The
  others the run did not read keep their values, and are counted and named: among `notInSnapshot` when it kept the values first, and
  as `createdDuring`, with their first 2,000 Ids in `createdDuringIds`, when it
  did not -- **Resume** then masks them alone, up to 2,000. The run ends partial,
  exit code 3, and a verification of its backup says incomplete. A run stopped
  before its end leaves that read to its resume, which looks from an hour before
  the first run began. When the org refuses that read, or the object shows the
  user no `CreatedDate`, the run says it **could not check**, names the object
  (`lateNotCounted`) and ends partial, never in success. So does the resume of a
  run that kept no value, when that run had read more than 2,000 records created
  since that hour. Three kinds it does not find: a record loaded meanwhile with
  a creation date set in the past, an older one an edit brought under the filter
  once the run had read past it, and one whose transaction had been open for
  more than an hour as the run began. Stop what does any of them while a masking
  runs, or apply it again. A run in slices counts them its own way
  ([What a run in slices does](#what-a-run-in-slices-does))
- **Who created them.** A flow or a trigger that adds a record to an object the
  run masks, each time the run updates one, leaves new records behind every
  masking. Salesforce gives them the user the run writes as for creator, so the
  run says how many of the records it left are that user's: on its line, on the
  tab, and per object as `createdByRunUser` in its `--json`, absent when the org
  did not say. They stay counted, as they may hold values the flow copied, and
  the run still ends partial. To mask without them, tick **Mute the target's
  automation for this run** in Apply's confirmation, or add `--mute-automation`:
  what the org has a bypass for then makes none. Turn off the rest while the
  masking runs. A run in slices says it the same way
- **What it finds as it ends.** An object that held no record when the
  run counted it is read again as the run ends, one request when it is still
  empty: records that came into it meanwhile with a value to mask are left and
  said the same way, and a run that kept no value ends partial for them too, for its
  resume to mask. When the org refuses that read, the run ends on
  `COUNT_FAILED`, exit code 1, with every record it had counted masked, and
  names the object. A session that ended is said as one, there and as the
  objects are counted: the page offers **Reconnect**, and the command line
  gives the line that signs in again. What the run left is kept with that
  backup, which its verification reads: when this machine's store takes no more
  as the run ends, the run says so (`leftNotKept` in its `--json`) and ends
  partial, exit code 3, even with every record masked. The other way round, a
  record deleted, or that left the filter, once the backup was read is not
  masked: the message counts it, and so does its object, as `leftSince` in the
  `--json`. A value changed in between on a record the backup does
  hold is masked, kept with the backup first, and a restore gives that one back
  (see **What someone typed since the backup**). Its result
  points to the backup, and **Open in Backups** opens the Backups tab on it.
  Unticked, the confirmation names instead the records no backup can bring
  back, and nothing is masked in slices. A resume takes
  no backup: the run it resumes took one, whose records alone it masks, and it
  is refused once that backup is deleted, or no longer gives back what it kept
  of an object left to mask, its file lost or cut short -- a run in slices
  resumed backs up each slice it has left. A run stopped in 1.94.1 or before
  did not say whether it kept the values first: with no backup of it kept here,
  its resume is refused too. A run whose own backup is lost or cut short stops
  before it writes that object, `SNAPSHOT_DAMAGED`, exit code 1. Both say
  why, and Apply, which takes a backup of its own, masks every record again.
  The records the runs before it left for want of a copy are counted and named
  with its own, and it ends partial for them too: it reads them again as it
  ends, and counts no more one deleted since, nor one whose masked fields are
  empty or hold only what a masking writes, an address at `example.invalid` or
  a constant of its rules. A made-up name reads as a name: a record another
  masking gave one stays counted, until a whole run masks every record
- **Every field of the template, or nothing.** Once the records are counted,
  and before Production Guard is asked, a run looks up every field its
  template names on the objects that hold records. A describe lists only what
  the connected user may read, so a field the org lacks and a field
  field-level security hides look alike: the run is refused, `MASKING_FIELDS_UNSEEN`,
  it names them and what may hide them, and it masks nothing. Give that user
  read and edit access to the field, or take the field out of the template; a
  template that ships is not edited, and **Create Template** starts from its
  rules. Those of Recognized personal fields are drawn from what the org
  shows: run it again without a resume, and it masks with the rules of the
  day. An object of which no field can be masked is named too, and an object
  whose rules mask nothing in this org refuses the run under
  `MASKING_MASKS_NOTHING`. A resume is held to the same check, and
  `sandforge dataops anonymize` ends on exit code 1. An object with no record
  holds nothing to mask, and refuses nothing
- **Emails sent or received are left, and said.** Salesforce lets no one change
  an email once it was sent or received, though it says of each of its fields
  that they may be: a rule on `EmailMessage` masks the drafts alone. The
  restore check, a dry run and a pipeline's simulation count the others
  (`neverChanged` under `--json`); the run does not send them, ends partial,
  exit code 3, and says what is left to do: delete the emails of the org, all of
  them, on **Emptying** or with `sandforge empty`, or make the copy again,
  anonymized. A run with nothing else to mask is refused before it writes,
  under `RECORDS_NEVER_CHANGED`, exit code 1. No resume is kept for them, which
  would be refused for good
- **The users are never masked, nor is what sets up the org.** Since 1.96.0, a
  masking of `User`, asked by name, by a rule of a template or by the rules of
  a file, is refused before a record is read, under `OBJECT_NEVER_MASKED`, exit
  code 1: its records are the people who sign in, and a made-up `Username` or
  `Email` would keep every one of them out, you included. So is one of
  `Organization`, `Profile`, `PermissionSet`, `Group`, `UserRole`,
  `OrgWideEmailAddress`, `EmailTemplate`, `ConnectedApplication`,
  `NetworkMember`, `ThirdPartyAccountLink`, `AuthSession` and their like, whose
  names and addresses are how the org works for everyone. A template with such a
  rule is neither saved nor imported; take the rule out of one saved before, or
  mask one of its other objects with `--object`. The names of the users stay in
  the org as they are. As for their addresses, Salesforce puts `.invalid` after
  them as it copies production into a sandbox: [Back into
  service](recovery.md#the-users), or `sandforge users`, asks back those of the
  people you name, and masks nothing. What the org classifies of its users in
  Setup masks none of them either, and a masking of everything recognized says
  how many it leaves. The erasure of one person is another matter: **Anonymize
  in place** ([data subject request](#personal-data-gdprccpa)) overwrites the
  record of a user you searched for and left ticked, as Salesforce lets no one
  delete a user. Its review names the fields: with `Username` or `Email` among
  them, that person signs in with neither any more, so leave your own record
  unticked
- **A record of another object the org refuses any change of is named by its
  Id.** An org may answer `INVALID_OPERATION` for a task among others it takes.
  The run masks those, and says of the ones refused how many they are, the code
  the org gave and their Ids (`notAllowed` under `--json`). A resume does not
  send them again. To mask them, edit or delete those records, or make the copy
  again, anonymized
- **A run that stops before the end says what it left.** A cancel -- the
  Masking tab's **Stop the run** while the run masks, or Live Operations',
  where it is listed -- honoured between two batches, between two records of
  the batch it is masking, which then writes none of them, or before the first
  write while it counts, waits on Production Guard or takes its backup; the org's daily API requests reaching 95%, past which
  the run makes no further call; an error; records the org refuses. The run
  then ends partial -- failed when it masked nothing -- and says, per object,
  how many records still hold their original values: in its result, in the
  message the page and its notification show, in the interface's language, in
  the audit trail (Reports: refused records as
  failed, records never reached as not sent; a run you cancelled as
  cancelled, or as stopped under `RUN_CANCELLED` when it had masked nothing
  and the org had refused nothing) and in the output log. The records it
  masked are counted apart from those that held nothing to mask, which it read
  and did not write (`recordsNothingToMask` in its `--json`, and
  `nothingToMask` per object). When an error stopped it, the page says why --
  the org out of reach, a proxy, a session that ended, or the org's own words
  -- and offers **Resume where it stopped** at once.
- **A phone or an email the org refuses.** A format rule of the org -- a phone
  written `+33 X XX XX XX XX`, an address that ends in two to four letters --
  can refuse what the template writes, `********6789` or a made-up address,
  and with it the whole record, which kept its name and its address. A record
  refused for its phone or its email is sent again: the phone as a number kept
  for fiction, in the layout of the one it replaces, which **Recognized personal
  fields** writes at once, then in up to three other layouts; the email as an address that reaches nobody, then the same under
  `.test`. When the org refuses each of them, the field is emptied, if it may
  be empty, and the rest of the record is masked. Once a layout is refused on
  200 records and the org took no other number for them, the run tries that
  layout no more; a number in another layout is still tried in its own. A rule
  that names neither, its error at the top of the page or on another field, is
  told by its message, and the phones and emails its formula reads are written
  so; one that reads another field the run writes is answered as **A record
  refused for the value of one field** below says, and one that reads nothing the run writes leaves the record
  refused, sent once. When the rule reads a formula field, which may read them
  for it, or the message is that of no rule the run could read, every phone and
  email of the record is written so, and emptied last: refused, the record
  would keep its real values. What
  the org takes at once is written as the template says. A text of the record the template redacts
  says the number, the address or the name its field ends up with, since 1.96.0: it said the one
  the org had refused. The result says, field by field, how many
  records hold a fictional number or another address, and how many nothing
  (`contactPoints`, their first 2,000 Ids in `contactPointIds`, in `--json`).
  The range kept for fiction holds 10,000 numbers: past them, a phone takes one
  no country gives, `+34312345678901`, its own, then, refused too, one of the
  range that another record may hold. A dry run cannot tell which
  will be: only the org's answer does. Each try is one more update of the
  refused records, counted with the run's requests
- **A field the org holds unique.** A passport number or a badge marked unique
  takes a value once in the org, whatever its case: a fixed value, a mask, a
  truncation or a format kept went on the first record, and the org refused
  every other whole, which kept its name, its email and its phone too. The
  first record now takes what the rule writes, and each other a value of its
  own, made up from the one it replaces: text for a text, a number for a
  number, an address at `example.invalid` for an email, within the field's
  length, never the value read, and the same for the same value in every slice
  of a run and in its resume. A value longer than its field, a digest in a
  field of twenty characters, is made up so too. In the mode `everything` a
  personal field that is unique, or an External ID, is emptied, and takes a
  value of its own where the org requires one. The page, under what a restore
  can bring back, `anonymize --dry-run` and an environment's plan name such a
  field before the run writes anything, with the methods the org takes there:
  Nullify, Fake, and Hash where its 39 characters fit
- **A record refused for the value of one field.** A value another record of
  the org holds, one a validation rule refuses, shown on the field or read by
  the rule's formula when its error is at the top of the page, one that is on
  no list of it: the record is sent again with that field made up
  another way, emptied, then made up in the layout of the value it replaces,
  and at last without it, so that the rest of the record is masked. The result
  names the field, why, how many records hold a made-up value there, nothing,
  or still what they held, and the method to give the field in a template
  (`values` in `--json`, per object); where a validation rule keeps the value,
  no method: it is changed in the org. A record that keeps a value is said
  masked in part, with the fields it keeps -- `8 records masked in part:
  Description, LastName and Email kept` --, in the notification, on the page, on
  the command line and in the MCP server's answer (`maskedInPart` in `--json`,
  per object). It is counted
  as not masked, `keepAValue`, and named by its Id: the run ends partial, exit
  code 3, and offers no resume for it. A resume that masks the rest says it
  again, and ends partial too; a run in slices ends `done` once nothing is left
  to mask, partial still, and says it with them all (`recordsKeepingAValue`).
  A way 200 records like it were refused is no longer tried: a record that
  keeps its value untried with every other says so (`untried`), and masked on
  its own, by its Id, it is tried with them all. A refusal about no field the run writes
  -- a rule that reads none of them, a locked record -- leaves the whole record as it
  was; its Id is in `failedIds`. A record someone changed while the update that
  masks it waited to go again, the connection cut and the org's answer lost,
  may be masked or not: the result says so, counts it among those refused, and
  names it (`mayBeMasked`, `mayBeMaskedIds`). One the first update never
  reached is left as they changed it, and the org refused nothing of it: the
  result says that, never that the org rejected it, and names it apart
  (`changedMeanwhile`, `changedMeanwhileIds` per object,
  `recordsChangedMeanwhile` for the run), still counted in `failed` and
  `recordsFailed`. A resume masks it, what they
  changed included, and once more what the first update had masked; a restore
  gives it back what they typed, and the values it held before in its other
  fields. The posts of its feed are counted with those of the
  records it masked. A masking that stops says how many of the records it left
  may be masked so, those of the call whose answer never came among them
- **Duplicate rules.** A masking writes one kind of value over every record
  -- the same `preserve_format` address, names drawn alike -- and an org's
  active duplicate rules then match the masked records with each other. Before
  its question, the read of what the org runs names, object by object, the
  active duplicate rules of what it writes over, as Restore's question and an
  erasure in place name them: a record a rule only alerts on is written, one a
  rule blocks is refused, and what a rule that reports writes, a duplicate
  record set and its items, stays. Only a record the org saved can be
  reported: once the org saved the first record of such an object, the run
  reads the org's clock, dated back to when that update went out; once its
  last write is in, it waits for what is left of 5 seconds after the last
  such record, the few seconds a rule's report takes to land, then reads the
  duplicate record items created since its first write that sit in a set
  holding one of the records it masked, and those sets created since: a query
  of the items, then a query of their sets for every 200 of them. An update
  whose answer never came counts as saved, since the org may have saved it.
  Its result says how many sets and items the rules wrote for the records it
  masked (at least that many past 2,000 items), that they wrote nothing, or
  that it could not be read, then how many requests that took, the clock
  included, and how long it waited (`requests`, `waitedMs`); a run that fails
  half way says it as well. What they wrote is kept, never deleted: every
  item names a record that stays, and a masking deletes nothing. The page
  warns when they wrote something or it could not be read, and `--json`
  carries it under `duplicates`. A run that saved no record of an object with
  an active rule -- every one refused, or none holding anything to mask --
  sends none of these requests and waits for nothing. A restore and an
  erasure in place read theirs the same way
- **Resume where it stopped.** A run that stopped before the end keeps, on
  this machine, where it got: per object, whether it was read to the end, the
  last record it handled, and the records the org refused. The Masking tab
  opens on the template of that run until you pick another, and offers
  **Resume where it stopped** beside Apply, and says whether the run stopped
  before its end or read every record and had some refused. The resume first tries
  the refused records again, by `Id`, then reads each object on from where the
  run stopped, so no record the first run masked is masked again. The records
  of a write whose answer never came are read back first: those holding what
  the run sent are done, the others go again -- an address
  already hashed would be hashed once more, and no longer give the same
  pseudonym as on the objects masked once. The resume's result says how many
  of the records it read back already held what that write had sent, and
  were not written again (`alreadyMasked` in its `--json`, overall and per
  object), a resume that fails or stops too; they are counted among those
  processed, not among those it masked. Apply still masks every record. A
  run that leaves nothing unmasked forgets where the last one of the same
  template, objects and filter stopped, and no other
  ([Several may wait](#several-maskings-may-wait)); so does a resume refused
  because the run's own backup was deleted. A resume
  the org would refuse is not offered: a field the run masks that you no
  longer see, or may no longer edit, is named, and the command line's dry run
  names it too. On the command line, `--abandon` gives such a run up, after a
  question unless `--yes`: nothing is written to the org, and its backup
  stays until the retention deletes it. A
  template whose rules changed since cannot be resumed, nor can a run the org
  refused more than 2,000 records of -- Apply masks those. Of the records the
  org refused for what they hold or for what the rules write, a resume says,
  before it goes and in the result of the run, that the org would refuse them
  again: change in the org what refuses them, then resume, or mask them with a
  rule the org takes. A run in slices
  resumes its set instead, with **Resume the run in slices**, whatever the
  org refused, and Apply waits for it (see
  [Stopped, resumed, given up](#stopped-resumed-given-up))
- **A run killed outright is resumed too.** A window that crashed, a
  command line killed: the run never ended, so it kept nothing as it ended. Before each write it sends, a
  run notes in a journal what that write sends -- each record's `Id`, the
  fields, a digest of the masked values, no value: trying values against it
  tells what the masking wrote, which the org holds, never what it
  replaced -- and, as each answer
  comes, where the object stands; before each page, the names it drew and
  the field history and the posts it has still to delete. The journal is a file only its
  owner reads, one per org, template, objects and filter, in `masking-journal/` beside the
  backups' folder: the extension's storage, or the command line's
  `--store`. Once no process writes it any more, the next Masking tab, dry
  run or run of that template on that org takes it for where the run
  stopped: the records of the write it was killed during are read back by
  `Id` first, as those of a write whose answer never came, so none of them
  is masked twice, and the rest is masked from there. A run that ends
  deletes its journal, and so does a new Apply of the same objects and filter,
  which writes its own. A
  journal a process still alive writes is left, the output log naming that
  process, and read once it is gone or after a day without a write. A
  checkpoint keeps 2,000 refused records at most, those still to try again
  included. A resume tries the records it read back first: once that write
  is answered, it holds the records the run it resumes left refused, and
  those it read back that the org refused again, and killed then it is
  resumed while they number 2,000 at most. A record read back and emptied
  since is not written, and counts one more until the next write. Past
  2,000 records the org refused for good during a run -- a record a resume
  tries again counts once the org refused it again --, the journal holds no
  `Id` more: such a run is not resumed, killed or not, and Apply masks them.
  What
  it holds through is a process killed, not a machine losing its power,
  whose last lines may never reach the disk. A host that keeps no backups
  on its disk writes no journal, and a run killed there is not resumed; a
  run in slices writes none either, its set and its checkpoint being kept
  as each slice is taken, after each write of it is answered, and as it
  ends: killed, it is resumed from the write it was killed during, whose
  records go again, masked from the slice's backup with the set's key, so
  each is given what it was given. On the command line,
  `--resume --dry-run` beside the run's own flags says what a resume would
  do, object by object -- the records it reads back, those it tries again,
  those past where the run stopped -- and writes nothing. It reads the
  records of the write in flight back by `Id` as the resume will, and says
  how many of them hold what that write sent: the number the resume's result
  says once it ran, unless the org changed them in between. An org that
  will not read them leaves that number unsaid
- **A resume carries on the last run of its template, objects and filter, and
  no other.** Before its first write, a run of whole objects notes, beside the checkpoints, that it writes
  the org, and what it is of: its objects, the template's rules by a digest,
  whether it keeps the values first. Its end, or the reading of its journal,
  removes the note. While the note is there, no resume carries on a
  checkpoint kept before it as if nothing had been written since. Each run
  keeps a note of its own, and the last run that said where it got is kept by
  name, with the runs it took the place of -- never by a date, which a clock
  set back can turn around. The journal of that run, given up on an error and
  left on the disk, or of a run that died writing and whose place it took, is
  never taken for where the org stands, and is removed. A new run, no resume,
  takes at its first write the place of the runs of the same objects and filter
  already dead: once it says where it got, or its journal does, their notes
  go, whether it read to its end or stopped short. Read to its end, it
  removes the note of a run that died even when it had nothing left to write.
  The note of a run another process is still writing stays: the run dates it
  again every hour it writes, and is taken for dead a day after the last. A
  run that sent no write leaves where the run before it stopped as it was. A
  note that cannot be kept stops the run before its first write, nothing
  masked
- **A run whose notes do not say where it stopped is resumed all the same.**
  Its journal does not read, or was given up by the run as it went on; its
  note, or what the machine kept of the last run that said where it got, does
  not read; it was killed with no journal, on a host that keeps no backups;
  or its journal was being written while another run said where it got. A
  masking only masks, so the resume starts from the last place this machine
  still proves the run had reached: the lines of its journal before the first
  that does not read, else what the store keeps of where it stopped, else the
  first record of each of its objects, which its note or its snapshot names.
  Records it may have masked past there are masked again: a hashed or
  shuffled value is then masked twice, and no longer matches the one another
  record was given for the same value, and someone a text already names by a
  made-up name may take another on their own record. The snapshot stays the one the run
  took before its first write, so a restore still gives back the first
  values. The Masking tab, `--resume` and its dry run say that the place was
  made again (`checkpoint.rebuilt` in `--json`), and the notes that did not
  read go. With **Delete the field history of the masked records**
  (`--purge-history`), such a resume deletes the history of the records it
  finds empty too, and the posts of their feed, as the run may have masked them. A resume is refused
  (`NOTHING_TO_RESUME`), naming that run or its journal, while a process
  alive writes it, when the disk refuses to read the journal or to keep the
  checkpoint, and when nothing is left to start from: the note does not read
  and the snapshot is gone, or a version before 1.96.0 left them, which did
  not keep what the run is of. The Masking tab then offers no resume and says
  why, in the language of the interface, and `--resume` and its dry run exit 1;
  Apply, or the same line without `--resume`, masks every record again. A journal the system would not open --
  another program holds it, or its rights refuse it -- may be sound: it stays,
  with the run's note, and once it opens the resume starts from where the run
  stopped
- **It is of the org, whatever alias names it.** A masking, its set of slices
  and its backup are of the org they masked, told by its Organization Id: on
  the command line, `--resume`, `--abandon`, `--restore` and `sandforge dataops
  verify` find them under another alias of it. A sandbox refreshed since is another org,
  whose records hold their values again: resuming there is refused
  (`NOTHING_TO_RESUME`), as it would leave unmasked what the run had masked
  before it stopped, and Apply, or the same line without `--resume`, masks
  every record; a run in slices is given up first
- **It goes on with the objects its run began with.** Records added or deleted
  since, a field the org classified since, change neither its objects nor its
  rules. Person accounts turned on since the run began are left as they are:
  the resume names their fields before it is confirmed and as it ends
  (`recognizedSince` in `--json`), and Apply, or the same line without
  `--resume`, masks them. When the run masks the person accounts and the org no
  longer shows them to the user, the resume is refused (`NOTHING_TO_RESUME`)
  until the user has access to Account again
- **Several may wait.** Masking something else ends none of them: see
  [Several maskings may wait](#several-maskings-may-wait)
- **One masking of an org at a time, on a machine.** A masking notes that it
  begins, before its snapshot, with the process that writes it, where every
  VS Code window and command line of the machine reads it. Another masking of
  the same org asked for meanwhile names that run and the process, and waits
  for an answer: two at once mask the same records twice, and the snapshot of
  one may keep what the other wrote as the value to give back. Apply's and
  Resume's confirmation has a box that masks beside it; the command line, its
  `--json` answer and the MCP server refuse it (`MASKING_UNDER_WAY`, exit 1,
  nothing written) unless `--accept-other-masking` is given, and a dry run
  says so; a pipeline's step fails, to be run again once the other ended. Of
  two that begin together, the second to note itself stops before it reads a
  record. A run killed, or one that has said nothing for a day, holds nobody.
  Another machine's masking is not seen
- **What the templates that ship write.** Sandbox Data Scrub replaces a
  website with `https://example.com`. HIPAA Health Data keeps the first three
  characters of a postal code, the region a ZIP code's first three digits
  name. CCPA California and HIPAA Health Data hash an email into an address at
  `example.invalid`, a domain that receives no mail: the same address becomes
  the same pseudonym on a contact and on a lead. GDPR Standard makes up an
  email at `example.invalid` too, as the Fake method does for every address
  it writes. Sandbox Data Scrub keeps the shape of an email's name and writes
  it at `example.invalid`, as Preserve format does for every address:
  `jean.martin@acme.com` becomes `xxxx.xxxxxx@example.invalid`. In a text
  field too short for the address, each of them writes a shorter one there,
  whole, and never the start of one, which is an address of another domain;
  a field of fewer than 20 characters takes no address. A made-up
  person is drawn from ten thousand names: no two
  records of one run get the same name while names last, nor the same
  address, which carries a short token, `first.last.ab12`; a name given again
  once names run out says in its address how many times, `first.last2.cd34`.
  A resume carries on from the names the run it resumes made up -- the
  checkpoint keeps how many times each was given, and no value of any record
  -- so it gives none of them again, nor any of their addresses, until names
  run out. Whoever a text names before their own record is masked, the contact
  of a case, takes on that record the name the text was given, since 1.96.0,
  from one slice to the next and in a resume, in another window too. A run stopped before checkpoints kept them is resumed as before,
  and may give again a name that run gave; the output log says so. A lead's
  street, city and postal code made up by Fake are a street, a city and a
  postal code, as a contact's mailing address is. The `Name` of a record that
  is someone, a service resource's or a messaging end user's, takes a first
  and a last name since 1.96.0; an account's takes a company's
- **A record of your own that is someone.** In **Recognized personal fields
  (automatic)**, and in every run in the mode `everything`, the `Name` of a
  custom object is replaced as a person's name, since 1.96.0, where another
  field of the object says that its records are people: a first or a last name,
  a birthdate, a personal email or phone, or, on an object named for people,
  `Patient__c` or `Mitarbeiter__c`, any email, phone or full name of theirs.
  Its first name, its last name and its `Name` then hold one made-up person's,
  in the texts too. A number typed there, `P-00042`, is replaced with the
  others; one the org gives itself, an auto number, stays. The `Name` of an
  object called by a word SandForge knows for something else keeps its value,
  though it has such a field: an invoice, a visit, a registration, a job
  application, a vacancy, an office, a lawsuit, a household, a supplier or a pet
  with a birthdate, in English, French, German, Spanish, Portuguese, Italian or
  Dutch -- it is read as any text of one line, for the names the record's other
  fields hold. So does the `Name` of an object whose field says someone else, a
  project's `Owner_First_Name__c`. An object called by none of these words is
  taken by its fields alone: read the plan, which names each object taken so,
  as the results do (`personObjects` in `--json`), and untick the field in a
  clone's details, or leave the object out, to keep one. A parent a clone meets
  only as it reads, which its plan could not name, is among the notes of its
  results, and of its simulation
- **GDPR Complete.** GDPR Standard masks a contact's and a lead's names,
  email, phone and mailing address, and an account's billing street and
  phone. GDPR Complete masks the same, the same way, and the other standard
  fields that hold a person's data: a contact's mobile, home, other and
  assistant phones and its fax (the last four digits kept, as for its phone),
  birthdate and assistant's name (emptied), other address, the coordinates of
  both its addresses (emptied); a lead's mobile phone, fax, city, postal code
  and coordinates; the name, email and phone a web form or an email gave a
  case (`SuppliedName` emptied, `SuppliedEmail` made up, `SuppliedPhone`
  masked); and the descriptions of contacts, leads, accounts and cases,
  redacted (see below). On a person account, its Contact rules mask the
  person's own `PersonMobilePhone`, `PersonBirthdate`, `PersonOtherStreet`,
  `PersonAssistantName` and the others, and its notes are the account's own
  `Description`, which no Contact rule reaches: redacted, the person's name,
  email and phones in it become those the run writes. On a business account,
  redact replaces only what it finds -- the phone and the billing street the
  run masks, an address, a number -- and a description that holds none of it
  is not written. GDPR Standard names no description, and masks the accounts
  as before. GDPR Complete leaves the middle name, which an org without middle
  names lacks -- a rule on it would refuse the whole run there --, and the
  state and the country: **Find the fields it leaves** names those your org
  has, and adds a rule for each to a copy. It is a template of its own rather
  than more rules in GDPR Standard and CCPA California: a run masks every
  field its template names or nothing, and a field more in a template that
  ships would refuse, `MASKING_FIELDS_UNSEEN`, every run of it that passed for
  a user from whom field-level security hides that field. Cases bring
  refusals of their own besides: a closed case an org's validation rule lets
  nobody edit is refused, with what the org said, and a user with no access
  to cases cannot run it. **Create Template** starts from its rules to leave
  out what your org refuses
- **Redact, in a text.** Redact is for free text -- a description, a
  comment -- whose value is not personal as a whole: it replaces the personal
  data it finds in the text and keeps the rest. It replaces what the personal
  data detector's content patterns find: an email address becomes one at
  `example.invalid`; a phone number one of the range kept for fiction,
  `+33 6 39 98 XX XX`, the range the rest of SandForge writes, and, in a run of
  Recognized personal fields, the very number a phone field that holds it
  takes, in the layout the text has; an IBAN, a card
  number, a social security number (the French NIR as well as the US one) and
  a number written after "account", "acct", "compte" or "RIB" become
  `[IBAN]`, `[CARD NUMBER]`, `[SSN]` and `[ACCOUNT NUMBER]`. An IBAN is one
  whose country gives IBANs, as long as that country writes them, whose check
  digits hold (mod 97), and a card number one that passes the Luhn check and,
  since 1.96.0, starts as a card is given somewhere, or stands after a word
  that says a card (see below): a
  product's code of the same shape, as a sample case's subject holds, stays,
  and so does a word written after an IBAN. A number the text names an IMEI
  or a SIRET, `IMEI 356938035643809`, `SIRET 732 829 320 00074`, stays; one of
  more than fifteen digits that is no card becomes `[ACCOUNT NUMBER]`. The personal data inventory reads
  them so too. A card is found in the layouts a short text's is (see
  below), and in other groups, `378282 246310005`, where its digits are an
  American Express's or a word before it says a card. The date or the expiry beside it stays, `[CARD NUMBER] 12/27`;
  its cryptogram, and a few digits that are nothing alone, go with it. It replaces too
  the values the same run masks in the record's other fields that name the
  person -- the names, emails, phones and addresses -- with what the run
  writes there, so that "Call Jean at jean@example.org" names the record's
  made-up person and address; where the run empties the field, the value
  becomes `[REDACTED]`. Since 1.96.0 it replaces the names of the people the
  record points at too, where the run masks their first and last names: the
  contact of a case, the contact or the lead of a task, the person of an
  account, the user who owns it. "Rémi called, ask ROY Remi" on Rémi Roy's
  case takes the names the run writes on his record; his first or his last
  name alone is replaced there, by the rule of the short texts below, and
  stays in a record about someone else whose text does not say his full name,
  but for his last name after a title such as Mr, "M. Roy", replaced in any. A run of
  **Recognized personal fields (automatic)** (`--anonymize-everything`)
  replaces the names of the people those records point at whether it masks
  their own record or not -- the contact of a case masked without the
  contacts, the user who owns it --, each by a made-up one, the same in every
  text of the run; their own record keeps their name.
  So does it, since 1.96.0, with the company a record is tied to, where the
  run masks the names of the accounts, by a Fake, a Mask or any rule on
  `Account.Name`, and always under the automatic template: "Devis Lumiere
  Fictive", the subject of a case of the account Lumiere Fictive SAS, takes
  the name the run writes on that account, or a made-up one where the
  automatic template leaves the account as it is. It is the account of the
  record, or, of an email, a comment or a custom object with no account of its
  own, that of the case, the contact, the opportunity, the quote, the order,
  the contract or the custom record it points at. The company a lead or a web
  case names itself is looked for in its other texts too, without its legal
  form as well. A company is found as a clone finds one (see short texts
  below), and one the record is not tied to stays.
  For that a run masks the objects with a text to redact
  first, then the accounts, then the people, reads the lookups of the rows that hold a text, two
  hundred a request, then each person and each account once, and leaves the name of anyone its
  own filter leaves as they are, but for the automatic template, which looks
  for them too. It holds in memory the names of the accounts it masked, for
  the titles of their contacts, 200,000 at most. Of an account someone gave
  another name between the read of its values and its masking, in a run that
  keeps them first, the titles are read for both names. A run resumed after its
  accounts were masked reads them in the values that were kept first, in the
  snapshot or the slices, a request more for two hundred accounts. Where none
  were kept, where they no longer read whole, or past those 200,000, it
  cannot tell what the titles call those accounts: it ends partial, exit
  code 3, and names `Account` in `namesNotRead`. A run begun again from the
  first record, over accounts an earlier one masked, takes the names it finds
  there for the real ones: resume the earlier run, or restore its values
  first. These requests are in the ones the plan counts, and under
  `--max-requests`. A first name the run leaves is read as well,
  a request more for two hundred people whose own texts it redacts, and stays
  there: "Marie Dupont called" becomes "Marie Oakdale called" where the last
  name alone is masked. A read the connection dropped is asked
  again, then stops the run where **Resume** takes it up. One the org refuses
  leaves those names in the texts: the run ends partial, exit code 3, and
  names the objects (`namesNotRead`), and **Verify** counts what stayed. Then
  restore the backup of its values, let the connected user read those objects,
  and mask again. A name of
  the record is found as a whole word, whatever its case and, since 1.96.0,
  under each way of writing it: a hyphen or a space between the words of a
  compound name, its accents or none, `JEAN PIERRE` and `jean pierre` for
  Jean-Pierre, never "Jean" alone; a name of one word without its accents
  with a capital, `COTE` for Côté, "la cote" and "Côte d'Ivoire" staying
  words of the language --
  a first name alone too, a common word among them: a text is read by a
  tester, and "Dean called" names him. In lower case it stays, since 1.96.0,
  where what stands beside it says the word and could say no one: "the rose
  garden", "the summer was long", "max power", "she will call", "mark as
  done". Anywhere else the doubt goes to the person: "Saw rose yesterday",
  "close the rose file", "hoy no está rosa", "is this mark?", and "Dean of
  Students" on Dean's own record --, never a placeholder the record
  holds for one, `Unknown`, `N/A`, `Non renseigné` (see short texts below); a
  phone by its last eight digits, whatever its layout -- spaces, dots,
  slashes, dashes, en dashes or brackets between its digits, one or several,
  `0171/1234567`, `06 / 12 34 56 78` --, its extension with it,
  `555-010-4477 x12`, run into a word or not, `tel0612345678`, and however its
  own field writes it, two numbers in one field each found by itself,
  whatever parts them -- a slash, a comma, a word or a space,
  `0171/1234567 / 0172/7654321`, `01 23 45 67 89 ou 06 12 34 56 78` -- or
  the second written by its end alone, `01 23 45 67 89/90`, while a number
  the record does not
  hold is read with one space, dot or dash between its digits, and one a
  slash or an en dash splits stays as read. A no-break, a narrow
  or a thin space, as French typography and a page copied from the web write
  them, is read as a space, and a no-break hyphen as a hyphen; and, since
  1.96.0, a digit of another script as the one from 0 to 9 it writes, Arabic,
  Persian, Devanagari or full-width, `٠٥٠ ١٢٣ ٤٥٦٧`, `０９０－１２３４－５６７８`: a
  phone, an IBAN or a card so written is replaced as one typed 0 to 9 is. A
  date stays, in those digits too, and so does an amount: one whose thousands
  such a space splits, or one beside its currency, `12 500 000 EUR`,
  `$12.500.000`. Digits in groups of three with no currency are read as a
  phone, `612 345 678`, `030 123 456`. Under one key, the same
  address or number gets the same replacement wherever it appears in the run,
  and another in the next window, as Fake and Hash. The markup of a rich text
  stays as it is, and so do its entities, a space written as one, `&nbsp;` or
  `&#160;`, read as a space; the values of its attributes are redacted as its
  text is -- a `mailto:` link, an image's alternative text. What stands
  between angle brackets and is no tag is read as text: the address in
  `From: Jane Doe <jane@acme.example>`, as a forwarded email writes it, or
  the number in `<tel:+33612345678>`. A date, a span of
  years, an amount, eight or nine digits run together (a case or an order
  number), and the digits of a link are left alone, and so are, since 1.96.0,
  the ten digits or more run together right after a word that names a code,
  `commande 7004512345`, `Ticket #5551234567`, where a card's, an account's and
  the record's own phone are still replaced, and so are the ten or eleven
  digits after one zero a phone is dialled by at home,
  `Pour toute commande : 0612345678`. In the mode `everything`, the IP address
  of a machine, `[203.0.113.7]` or `[IPv6:2a01:e0a::1f:20]` in the headers of an
  email, becomes another of the ranges kept for documentation, `192.0.2.24` or
  `2001:db8::3f1a:90c2`. Four numbers after a word that names a version or a
  clause stay, `version 10.21.113.77`, `Chrome/10.21.113.77`, `clause 4.1.2.3`,
  and so do a mask, the address of a link, and one of seven digits or fewer
  that nothing beside it says is a machine's. In
  `standard`, one of eight digits or more is read as a phone number, and the
  others stay. In the mode `everything` too, and under the automatic template,
  since 1.96.0, an address and a name are read in the other forms a text writes
  them in, and what replaces one is written in the form it had, every character
  around it kept:
  - in a link, escaped or not, `?email=jane%40acme.example`,
    `mailto:jane%40acme.example`, `?name=Zelmirande%20Quorvath`,
    `/in/zelmirande-quorvath`, `?first=Zelmirande&last=Quorvath`; the record's
    own phone goes too where the link says it is one,
    `https://wa.me/33612345678` or `?tel=0612345678`, and a login where it says
    a user, `/users/zquorvath` or `?user=zquorvath`, and so does a last name of
    several words written in one, `/in/jean-levorlatin` for Jean Le Vorlatin;
    the other digits and words of a link stay, a first or a last name alone
    among them
  - with an entity, `Z&eacute;lie`, `jane&#64;acme.example`
  - in the encoded words of an email's headers, `=?UTF-8?B?…?=` or
    `=?iso-8859-1?Q?…?=`; one in a charset SandForge cannot read, or broken,
    becomes `[REDACTED]`
  - in the body of a message kept in a text, in quoted-printable, `Z=C3=A9lie`,
    or in base64 after its `Content-Transfer-Encoding: base64`
  - cut in two, by a hyphen at the end of a line, a soft hyphen or a zero-width
    space
  - over the tags of a rich text that end no line, whatever the tag, a comment
    or an entity among them, `Qu<b>orvath</b>`,
    `<b>Zelmirande</b>&ensp;<i>Quorvath</i>`: each word of a name is replaced
    where it stands, and every tag kept, but for a `<wbr>` within the name. So
    is an address, a login, a link, a phone, a card, an IBAN or a social
    security number a tag cuts, `4111 <b>1111 1111</b> 1111`, written whole
    where it begins. What a tag alone parts is read apart, as the page shows it:
    a title after a label, `<label>Dossier 12</label>Mme Quorvath`, an address
    after a name, a phone after a postal code, `<b>75011</b> 01 23 45 67 89`. A
    paragraph, a cell, a list item, a `<br>` or an image ends a line, and a name
    or a number in two cells is read as two texts are, but for a name a label, a
    heading or the record itself says is one ([The names read in a
    text](#the-names-read-in-a-text)). Digits a tag cuts that
    prove nothing stay, `12 <b>500</b> 000`, and so do an IP address a tag cuts
    and, of a phone the record does not hold, the last digits raised as a note
    is, `0171/12345<sup>67</sup>`, with the digits before them; a word in lower
    case a tag alone parts from an address after it goes with it,
    `colis<b>jane@acme.example</b>`
  - run together, `ZelmirandeQuorvath`, but for a name of three letters or
    fewer and for two words of a sentence, "rosewater" where a contact is named
    Rose Water; and in what is a login, `login: zquorvath`, `ACME\zquorvath` or
    `/users/zquorvath`, with the initial of a first name of its person, but for
    a word of a sentence, "user brand guidelines" where a contact is named Bruno
    Rand
  - spelled out, `jane (at) acme.example` or "jane [at] acme [dot] example";
    with spaces alone around its sign, `jane @ acme.example`, where the record
    holds the address, where a name or a login stands before the sign, or what
    has a dot, an underscore or digits after its letters,
    `j.roy @ acme.example`; "webinar @ zoom.us", "arrive (at) noon",
    "3 @ 5 EUR" and "meet at acme.example" stay
  - an address whole, with the signs its first part holds: an apostrophe between
    two letters, `jean.o'rourke@acme.example`, `d'angelo@acme.example`, where
    `l'adresse d'anne@acme.example` keeps its `d'`; outside a link, `&`, `/`,
    `!` and `~` between two letters or digits, `r&d.kessler@acme.example`,
    `kessler/robert@acme.example`; a guest's,
    `zq_acme.example#EXT#@tenant.example`; whom a mailing went to,
    `bounce+zq=acme.example@bounce.example`, `zq=acme.example@mailer.example`,
    where `email=zq@acme.example` keeps `email=`; several of
    one host, `{zq,j.doe}@acme.example`; a machine for a host, `zq@[10.0.0.1]`;
    one a space or a line's end cuts, `zq@acme .example`; and, in a text as long
    as its field, what the field left of one at its very end,
    `zquorvath@acme-indus`. What has the shape of one alone stays: a picture,
    `logo@2x.png`, one an email shows by its `cid:`, the version of a package,
    `vue@3.min.js`, a channel of Teams, `19:…@thread.tacv2`. One a line break of
    a rich text cuts is not read, `rkessler@<br>acme.example`

  In the mode `everything` too, and under the automatic template, since 1.96.0,
  a number the text names goes with whatever signs part it, in a long text as
  in a text of one line. The word stands before it in the sentence, as a label,
  in the cell or on the line before, or in the name of a key,
  `"customerSsn":"219456789"`; each word is read with the shapes its numbers are
  written in and no other, so that the same digits beside another word, or
  beside none, stay:
  - a social security number becomes `[SSN]`: `SSN 219456789`,
    `Social security number: 219/45/6789`, `NIR 1850578006084`,
    `Sozialversicherungsnummer: 65 180539 W 007`, `AHV-Nr. 756.1234.5678.97`,
    `Seguridad social: 28 12345678 40`, `PIS 120.12345.67-8`,
    `NISS 85.07.30-033.28`, `NINO: QQ123456C`, `SIN 046 454 286`,
    `マイナンバー：1234 5678 9012`. One between long dashes,
    `219–45–6789`, needs no word
  - the number of an identity card, a passport, a residence permit, a driving
    licence or a tax register becomes `[ID NUMBER]`: `DNI 12345678Z`,
    `NIF 12345678-Z`, `NIE`, `CURP`, `RFC`, `RUT`, `CUIL`, `CPF`, `RG`,
    `codice fiscale`, `BSN`, `PESEL`, `CPR`, `Personnummer`, `Fødselsnummer`,
    `Hetu`, `PPS`, `NHS number`, `Aadhaar`, `PAN`, `TFN`, `Steuer-ID`,
    `Steuernummer`, `Numéro fiscal`, `주민등록번호`, `身份证`,
    `Personalausweis L01X00T47`, `carte d'identité`, `carta d'identità`,
    `cédula`, `identity card`, `titre de séjour`, `在留カード`,
    `Passport No: 12AB34567`, `passeport`, `pasaporte`, `Reisepass`,
    `passaporte`, `パスポート番号`, `permis de conduire`, `Führerschein`,
    `運転免許証`. Italy's tax code and Mexico's CURP need no word. A company's
    stays, `NIF B12345678`, and so do a year, years or a day after the word,
    `Passport 2027`, `RUN 20261231`, an amount or a count, `driving licence 10
    000 EUR`, `Passports: 12500 issued`, and, after the word for a document,
    fewer than six digits with no letter, `residence permit 75011 Paris`. After
    `RUN`, a number needs its last digit after a dash, `RUN 12.345.678-5`. The
    number of any other country's
    document, or one that no such word names, is not read: `ref 12AB34567`.
    Digits a payload gives by themselves are read by the name of their key or
    element, `<Customer_SSN__c>219456789</Customer_SSN__c>`, and not with those
    of the next one, `<Qty>5</Qty><OrderId>7004512345</OrderId>`, but where both
    are the parts of a phone, `<AreaCode>212</AreaCode><Number>5550123</Number>`,
    which goes whole
  - a phone number becomes one of the range kept for fiction after a word that
    says phone, whatever its layout, eight or nine digits run together among
    them, which stay beside any other word: `Tel: 612345679`,
    `Tlf. 612345679`, `"mobilePhone":"612345679"`, `Tel 06/12/34/56/78`; after
    `Mobile`, `Cell`, `Portable` or `Handy`, a thing sold as well, the digits a
    mobile number has alone. One its extension is run into needs no word,
    `212-555-0147ext33`
  - a bank account becomes `[IBAN]` or `[ACCOUNT NUMBER]`, whole: an IBAN in
    lower case, with dashes or dots, in any groups or run into its word,
    `iban fr1420041010050500013m02606`, `IBAN: FR14-2004-1010-0505-0001-3M02-606`,
    and a French RIB, `20041 01005 0500013M026 06`, where the check digits or the
    key hold, a word before it or not. After `IBAN`, `RIB` or `BBAN`, one with a
    figure wrong or its last figures left out goes too; a code of the same
    shape that no such word names stays

  There too, what is no one's number stays, whatever digits stand beside it, but
  for the record's own phone and a number a word says is a phone:
  - a day and its hour, `2026-12-31 14:30`, `31.12.2026 14:30`, `12-31-2026 2:30
    PM`, `31 12 2026`, `31 déc. 2026 14.30`, `20261231143005`, the time of a log
    and of a quoted email; from a day to another, `01.01.2026-31.12.2026`, from
    an hour to another, `09.00-17.30`, and years, `2023 2024`. A day whose year
    has two figures is one where nothing but an hour, another day or a phone
    comes after it, `31.12.26 14:30`; and an hour with dashes, dots or spaces is
    one where its digits end there, `2026-12-31 14-30-05`: the phone of
    `2026-12-31 14:30 06-12-34-56-78` goes
  - an amount, a quantity and a ratio: with a decimal point, `250000.00`, or in
    thousands with their cents or round to a thousand, `12 500 000,50`,
    `10 000 000`, a currency beside them or not; any other beside a currency, by
    its sign, its code or its name, `1234567890 €`, `12 345 678 F CFA`,
    `EUR 45000-55000`, before `%`, or before what it counts, `1073741824 bytes`,
    `12 345 678 rows`. Where the number may be dialled as it stands, ten digits
    in a row or three groups of three, a unit is one as it is written, `KB`,
    `Ko`, `ms`, and like the name of what is counted, only where no word
    follows: in `2125550147 to confirm` and `2125550147 Ms Kessler` the phone
    goes. Digits past the first groups of a phone are more of it,
    `212 555.0123`, and in groups of three with none of these they are a phone,
    `612 345 678`. A phone typed with one dot alone, `612.345678`, reads as a
    number with decimals, and stays unless it is the record's own or a word says
    it is a phone
  - a UUID, `550e8400-e29b-41d4-a716-446655440000`, and the id Salesforce gives
    an internal error, `1717171717-123456 (-1234567890)`
  - the coordinates of a place and any number with a decimal point, whatever its
    digits, `48.856614, 2.352222`, `8.34615917`, `0.1 0.2 0.3`; with a comma,
    two side by side or one after its word, `48,8566140 2,3522219`, `Latitude
    48,8566140123`; and a version, after its word or by a group that is a zero
    alone, `version 12.10.4567.1234`, `16.0.17126.20132`, but for the groups of
    a phone, `Office 212.555.0147`, `T06.12.34.56.78`
  - a code in groups after its word or its letters, `Order 4500-123456`,
    `Invoice 2026-000123`, `SAP-4500-123456`, but for one in the groups of a
    phone of a country, `Order 212-555-0123`, `Ref 33 6 12 34 56 78`; and a
    company's number after its word, `SIREN 732 829 320`, `TVA BE 0412.345.678`
  - what a machine writes: a value of a JSON body with no quotes,
    `{"id":7004512345}`, and one whose key or element names a code,
    `"orderId":"7004512345"`, `<OrderId>`; a time counted since 1970, in
    milliseconds, `1767225600000`, and in seconds where a word, its key or the
    level of a log's message beside it says so, `issued at 1767225600`,
    `created=1767225600`, `1767225600 INFO`: ten digits that start with 1 are a
    German mobile as often, and go with none of these; the code of an error,
    after a word for one, `Error code 2147942405`, `errno`, or under zero after
    a word that says an error, `HRESULT: -2147024891`, `returned -2147024891`,
    where `Call returned 2125550147` and `SMS error: 33612345678` go; and the
    figures of a drawing, `viewBox="0 0 1200 1200"`, the
    `d` of a path. A JSON value that is someone's, by its key, by the digits of a
    card or as the record's own phone, becomes a number too, and the body
    still parses: `{"ssn":0}`, `{"phone":33639981234}`. A key says so where it
    names a phone or a line, `mobile`, `msisdn`, `caller`, `wa_id`; where it says
    who is called or written to, `from`, `to`, `recipient`, `contact`, `sms`, of
    ten digits or more that are no time and no day; and where it says whose or
    which number it is, `number`, `customer`, `user`, `recipient_id`, of a
    mobile after the code of its country. Under any other key a number stays,
    `{"id":7004512345}`. A time in
    milliseconds that nothing names is taken for a French social security
    number where its digits have a month at the place of one's, one in eight

  A Redact rule of a template you write reads none of these forms, but for a
  plain address in a link: mask the texts that hold them by the automatic
  template. What it does not
  recognize stays: the name of someone the record neither holds nor points at
  -- under the automatic template, no record of the run --, a street
  written out in the text, what a picture or a PDF shows, base64 that no header
  of a message announces, and the body of a message in a charset SandForge
  cannot read. For a field that is personal as a
  whole, pick Fake, Hash or Nullify

  A text grows when an address or a number is replaced by a longer one, and an
  org refuses a record one of whose texts is longer than its field. So a text
  that no longer fits is cut to the length of its field -- the source's in a
  clone, the target's in a Sync and a replay --, at a word, never inside an
  address or a token a run wrote; a masking or an erasure in place never cuts a
  text shorter than it was read. What stood at its end is lost: since 1.96.0
  each run names the texts that lost theirs, by field, with how many records:
  in its results, in the message of a masking, and in the `--json` of a
  command, as `result.textsCut` of a clone and of an Autopilot run,
  `anonymization.textsCut` of a Sync, `replay.masked.textsCut` of a replay and
  `coverage.textsCut` in the manifest of a frozen dataset. A dry run of a clone
  or of a Sync counts them before anything is written; the review of an erasure
  does not, what it writes for the person being made up as it runs. In a run
  that anonymizes everything and in a frozen dataset, the cut leaves no half of
  an entity, `&eacute;`, nor of a tag, `<img alt="a > b">`, and closes again
  the elements the text had open there, `</p></td></tr></table>`; elsewhere a
  text of one long word may still end on part of an entity

- **Short texts, in a copy.** A Forge clone in the mode `everything` and a
  Sync run that anonymizes read, besides,
  each text field of one line that no rule names -- a reference, a title, a
  subject, a task's and an event's among them since 1.94.0, and, since 1.96.0,
  an encrypted field the source shows unmasked -- for the
  personal data it holds, and replace what proves to be
  someone's where it stands, as Redact replaces it in a long text, held to
  the field's length. A short text holds codes more often than sentences --
  an order, an invoice or a build number, a product's reference, a barcode,
  a SIRET -- which a long text's shapes read as a phone, a card or a social
  security number: in a short text, of one word or several, only this is
  replaced: an email address, an IBAN whose check digits hold, a French
  social security number of fifteen characters whose key holds, a US one as
  it is written, a card number of fifteen to nineteen digits that passes
  Luhn and starts as a card is given somewhere -- a bank's, an airline's, a
  fuel company's, a country's own --, or that a word before it says a card,
  `Card 1000 2000 3000 4000`, written as a card is -- run together, or in a card's groups split by
  spaces, dots or dashes, of one kind or several, `4111-1111 1111.1111`, a
  no-break or a thin space read as a space and a no-break hyphen as a
  hyphen, as in a long text; split otherwise, by slashes, tabs, two spaces or
  an en dash, `4111/1111/1111/1111`, or run into a word that says a card,
  `Nº4111 1111 1111 1111`, or into a currency or other letters alone after it,
  `4111111111111111EUR`, it is one where its first digits are those a card
  issuer gives (Visa, Mastercard, American Express, Discover, JCB, UnionPay,
  Maestro, RuPay, Mir) -- letters and digits mixed after it are a code's,
  `4111111111111111A7B2`, and stay --; a
  date, an expiry and a cryptogram written beside it stay as read,
  `[CARD NUMBER] 12/27`, `[CARD NUMBER] 1227 123`, and so does anything else
  beside a card whose first digits are an issuer's, five digits or a phone
  number, `[CARD NUMBER] 0612345678`, or one more group of four,
  `[CARD NUMBER] 6855` (more digits by four after a card make
  a longer number: a reference of twenty-four
  digits by four stays as read; one of twenty whose first sixteen an issuer
  may give, or whose first or last four read
  as an expiry or a year, or of twenty-three whose first four read so or
  whose last seven read as an expiry and a cryptogram, has the rest
  replaced where it passes Luhn and starts as a card, as a card and its date are written so); a
  row of years, `2023 2024 2025 2026`, stays;
  two numbers side by side,
  `Lot 20241105 0001234509` or, since 1.96.0, `5500 0012 / 3400 0000`, a sign
  that sets things apart between groups a space splits, stay as read. A
  bare number of sixteen digits that passes Luhn and starts as an issuer's,
  which one reference in ten may, is replaced: nothing in the text tells it
  from a card --, a number
  written after its country code (`+`, or since 1.96.0 none before a French one
  in its groups, `33 1 98 76 54 32`), one written as it is dialled at home
  since 1.95.0 -- in the groups of a country, `06 12 34 56 78`,
  `(212) 555-0123`, `212-555-0123`, `020 7946 0958`, or in any layout after a
  word that says phone, `Tel 0612345678`, `Mobile: 06.12.34.56.78` --, the
  name, the email or the phone the run wrote over on the record -- a name
  with a hyphen or a space between its words and with its accents or none, as
  in a long text, a phone in any
  layout, `04.98.76.54.32` and `04/98/76/54/32` among them, by its last
  eight digits --, and the web address the run empties on the record, its
  website or a profile, whatever its protocol, `www.` and its final slash:
  `acme.example` where the record holds `https://www.acme.example/`, as in a
  long text, never a page under it nor any other link -- but for an address, a
  first and last name side by side or the record's own phone in one, which a
  one-line text is read for in each form a long one is, since 1.96.0. An
  identifier takes the token of what proved it: a card `[CARD NUMBER]`, never
  `[SSN]`, and `[IBAN]` where the text says an IBAN just before it. An IMEI,
  which carries a Luhn check digit by construction, stays since 1.96.0: no
  card starts as one, and one the text names is read so. Any other
  number stays as read, with or without separators -- ten digits in a row, an
  order number as often as a phone; groups a part number is written in too
  after a word that names one or inside a longer code, `Order 212-555-0123`,
  `Part-212-555-0123`; three groups of three, `912 345 678`, a SIREN as often;
  after `Mobile` or `Portable`, a thing sold as well, digits no mobile number
  has, `PC portable 0123456789` --, and so does a part of
  the record's address, any other value the run empties and one of fewer than three
  characters: a country code `IT` took "Head of IT" for the record's. A
  placeholder the record holds for a name is never looked for -- `Unknown`,
  `N/A`, `TBD`, `None`, `Inconnu`, `Inconnue`, `Non renseigné`,
  `Non communiqué`, `NC`, `N/C`, `[not provided]`, `[[Unknown]]`, whatever
  the case, the accents and the signs around it,
  `(unknown)` and `NON RENSEIGNE` among them --: typed in its department
  too, it stays there. The record's first name -- a value of one word, of a
  field whose name says a first name, a given name, a prénom, a Vorname, a
  voornaam, a primer nombre or a primeiro nome, or is a nombre or a nome alone,
  its plural's letter ending it, `Prenoms`, and, besides, only a role, an
  ordinal or a number, `Customer_First_Name__c`, or, since 1.96.0, which of
  the person's first names it is, `Preferred_First_Name__c`,
  `Legal_First_Name__c`, `Prenom_usuel__c` or `Prenom_d_usage__c`, never a
  letter alone, `Prenom_N__c`; any other value, a whole name or the value of a
  field whose name says another word, `Nom_Prenom__c` or
  `Prenom_Patronyme__c`, is looked for alone, and there a first name that is
  a common word takes "Dean of Students" for the record's, as in 1.90.0 --
  is looked for beside another of the record's names, its last name or
  its company's, spaces or one sign between them,
  a bracket among them, and two words at most, a middle name, an initial or
  a particle, `Dean Martinez`, `MARTINEZ, Dean`, `dean.martinez`,
  `dean j martinez`, `Martinez (Dean)` or `Dean de Martinez`, in a couple,
  `Dean and Jane Martinez`, and where it is the
  whole text, a nickname: a contact named Dean keeps "Dean of Students" as
  his title, and "Martinez, Dean of Students" keeps it too; a middle name,
  `MiddleName` or `Middle_Name__c`, is looked for so too, "Dean James" being
  a first and a middle name side by side, and "Dean J." a first name beside
  the initial its field holds; and, since 1.96.0, alone in a sentence, with
  its capital, "Rémi called" or "Rappeler Marie demain", but where it says
  a noun beside its article or its
  adjective, "La Victoire" or "Pierre blanche", a saint or a place named
  after one, "Sainte-Marie" or "San Diego", a street, a school or a brand
  known by both names, "place Victor Hugo", "Victoria Street" or "Thomas
  Cook", or half of a compound name, "Jean-Marie". A first name that is as
  well a word a sentence, a title or a calendar writes with a capital,
  "Dean", "Summer", "Grant" or "May", or a
  town, a region or a country as often, "Nancy", "Florence", "Victoria" or
  "Paris", is replaced beside a word that says someone, "Call Dean
  tomorrow", "Dean called", "Rappeler Nancy" or "Bonjour Florence", and stays
  anywhere else, "Dean of Students", "Due in May", "Livraison
  à Nancy" as "Une question de Nancy". Typed in lower case, a first name is
  replaced beside such a word too, "rappeler marie demain" or "marie a
  rappelé", unless it is a word of any sentence, "call mark as done" or
  "avec elle"; the last name is looked for alone. Left
  as read: an External ID, a field the org holds unique, the fields a Sync
  matches on or an earlier run of its configuration did, a field a clone's
  target holds unique or as an External ID, a picklist, a field the org
  computes, and a field you took out of a clone's selection. Of these, what a
  write finds records by is named, with how many records, when it holds
  something the run would replace elsewhere: `result.heldInKeys` of a clone
  and of an Autopilot run, `anonymization.heldInKeys` of a Sync. A key is
  never cut either.
  In a clone and in a Sync, every text is read too for the first and last
  names together of the people of the run's other records, by their first name
  or by another the record holds, the one they prefer, use or bear by law, and for the
  companies its record is tied to, itself among them, each replaced by what
  the run writes on their own record. A company is found by its whole name,
  or, with its capitals, without the legal form at its end: "Lumiere Fictive"
  for an account "Lumiere Fictive SAS", a legal form written after it going
  with it, and, since 1.96.0, in a run that anonymizes everything, "LUMIERE
  FICTIVE", all in capitals, where that name has two words or more, one of them
  no word of any text: "TOUT LE MONDE" stays for Le Monde SAS; by its whole
  name alone where the rest is short or any text says it, "Orange SA", "Total
  SE" or "Air SAS". Where any text says the whole name too, "Total", "Express"
  or "Le Monde", it is found, since 1.96.0, as its record writes it alone,
  capitals included: "livraison express" stays. What stands beside it may say the word
  all the same, a label, an amount or a phrase of any text, "Colour: Orange",
  "Total: 12 500 EUR", "the Total is wrong", "Next step" or "PO Box 123": it stays there.
  Wherever nothing does, it is the company's and is replaced, after an article as well,
  "the Apple headquarters", "our Total contact", or before a number, "Contrat Total 45
  sites". So is replaced, since 1.96.0,
  the company of an account the run does not copy, which takes a made-up name,
  and the one an email, a comment or a task is about through a case or an
  opportunity the run does not copy. One the record is not tied to stays: a
  campaign, which no lookup ties to an account, keeps the company its name
  quotes, "Lumiere Fictive fair", in every module. A name made of two words a
  sentence may put side by side, "mark stone" or "will power", is found with a capital to
  each alone, or beside a word that says someone, "call mark stone": "Max power
  3.5 kW" and "la luz roja" stay where a contact is named Max Power or Luz Roja,
  "12 Hope Street" and "Max Power 3.5 kW" take the name written on the record
  of a contact so named. A contact typed for a service, a role, a room, a
  document or a place, "Help Desk", "Purchase Order" or "San Marino", is found,
  since 1.96.0, in the texts about that contact alone, with a capital to each
  word: "open a help desk ticket" stays, there too. Where the last name is no such word, the first name
  being one asks for nothing, since 1.96.0: "will müller", "Hope de la Tour" and
  "mark van dyke" are found as they are typed. So is a name whose two words a
  sentence says now and then, "Quote for rose waters", "New customer waters
  rose" or "if rose waters the buyer calls", but where the sentence can say
  nothing else: since 1.96.0, "the waters rose", "when rose waters the garden"
  and "the summer rains are late" stay where a contact is named Rose Waters or
  Summer Rains. Two words of either kind are found however they are typed in the
  texts about the person themselves, "mark stone" on Mark Stone's own task, "the
  waters rose" on a case of Rose Waters. A sentence takes the name all the same
  with a capital to each word, "The Waters Rose", or where what follows does not
  tell, "the rose waters smell nice". With a capital to the first name alone, a
  last name that is a verb as well is found where nothing the verb takes
  follows, "Rose waters, directrice" or "Vu avec Rose waters"; it stays where
  it may be what someone does, "The call from Paul marks the start", and so does
  a real name typed so, "Send Rose waters the quote" or "Marie parks, directrice".
  A "will" or a "may" after its subject is the verb wherever it stands, "she
  will power on", "this may best suit you", and stays. What stays of the others is said by
  the verification, for someone to read ([Verifying a
  masking](#verifying-a-masking)). A text that is a person's first and last name and
  nothing else is theirs whatever its case and whatever stands between the two,
  "max power", "marie_dupont" or "Dupont / Marie": a field whose name says
  nothing of who it names. The name a web form gave a case, or an email its
  sender, is looked for in every text where the address given with it holds
  both its first and its last name before the `@`, and else in the texts about
  its own message alone, a tool's or a shared box's as often as a person's: the
  run's results and the verification of a clone's values say how many. The first
  name alone of someone the record points at, the contact of a task or of a
  case, or of whoever one of its fields names, the web name of a case or the
  assistant of a contact, where the address or the name itself says a person,
  "Jean Roy" and not "Microsoft Teams", is looked for as the record's own is, in a long text too: "Call Marie" on a task about Marie
  Dupont takes the first name written on her record. So does the first name of
  someone else beside a last name the run does not know, "Marie Martin" on that
  task: a capital says a last name no better than "Marie Monday". A first name
  replaced once in a text, alone or in a full name, is followed through the rest
  of it, in lower case too, since 1.96.0, every paragraph of a rich text: "Spoke
  with Rémi. Close the rémi file." keeps neither. One that is a word as well,
  "Hope", "Mark" or "Claire", is followed so in the texts about the person, where
  nothing beside it says the word, "the hope file" or "colis de claire"; in a
  text about someone else, only beside a word that says someone, "call mark
  back". What stays then: the word where the sentence says it, "we hope so",
  "mark the case", "max amount" or "mur en pierre"; a town or a country in lower
  case, "livraison à nancy", but beside a word that says someone; and a word
  nothing tells from the name, "elle", "the june file" or "pay cash". The
  verification lists the last two, on the records about that person, for someone
  to read. A last name alone is
  looked for too, since 1.96.0. After a title, Mr, Mrs, Dr, Mme, Frau or Sra.
  among them, a rank or a profession, or before one in Japanese, 田中様, it is that of anyone whose
  name the run holds, in any text. Without a title it is looked for in the
  texts of the person's own record and of those that point at them, in any
  case, "Dupont called", "dupont called", "Duponts Vertrag" or "J. Dupont". One that is a common
  word too, "Long", "Petit" or "Rosa", stays there where the sentence may say
  the word, "a long call", "Petit colis perdu" or "una luz rosa", or where a
  label, a date, an amount or a phrase says it, "Colour: White", and is
  replaced where a title or the sentence says someone, "Mr Long" or "Long
  called"; a street's stays, "rue Dupont". One that is a small word of any
  sentence, "Le" or "Do", goes after a title or with its capital within a
  sentence, "seen with Do", and stays elsewhere, in lower case or in a text all
  in capitals. Replaced likewise is that of whoever one of the
  record's fields names, "Roy called" on the case whose web name is Jean Roy or
  Mrs Roy; a name written in one word in Japanese or Chinese, 佐藤健, is looked
  for by what it begins with, 佐藤様.
  The initial of their first name goes with it, "J. Roy". The other half of a
  name a hyphen joins becomes `[REDACTED]`, "Dupont-Martin", and goes without a
  trace after a title or a first name, "Mrs Dupont-Martin". What a hyphen joins
  and is no name stays, "Dupont-Renewal" or "SAV-Dupont", and so does any part of
  a code, "SKU-DUPONT-4417". A first name the run does not know
  beside a last name replaced so, a relative's, becomes `[REDACTED]`: "Tor
  Dupont" on Marie Dupont's case. Someone else of that last name, after a
  title, takes the made-up one of the person the run holds. The other forms a name is
  read in, under a label, with its ending, cut or without its accents, each with
  an example, are in [The names read in a text](#the-names-read-in-a-text). What
  stays as written: the first or the last name alone of anyone else, "Call Marie" or
  "Dupont called" on
  another contact's task that does not say her full name, a last name that reads as a verb, "Rose waters the garden", a list that
  writes one last name first, "Martin, Falk and Zed" for Falk Martin, a last
  name alone in a link of a one-line text and the name of someone whose record the run does not
  read -- a clone of whole tables reads those of records it does not copy too --: the
  verification of a
  clone's values looks for the names of the run in the copies as the run does ([Verify the values of a run that
  anonymized](../forge-reference.md#verify-the-values-of-a-run-that-anonymized)),
  and a clone's command line says so before the run. A clone's results count
  the short texts it read per object after the run (`short texts read: 3 of 2
  object(s): Contact 2, Case 1 (…)`), and `--json` names them per object
  under `shortTexts`; Sync's command line says
  how many such fields it read, and `--json` names them per object under
  `shortTexts`, in its head beside `anonymizedFields` and in its
  `anonymization`. A Sync delta configuration whose
  watermarks were recorded before 1.89.0, which copied its short texts as
  read, or before 1.91.0, whose short texts kept a card in groups of mixed
  signs or beside a date, or before 1.95.0, which recognized fewer fields
  and phone numbers and kept in the texts the names of the other records,
  or before 1.96.0, whose texts kept the first and the last name alone of whoever a
  record is about, reads each object whole once, and says so:
  "anonymization rules updated by SandForge". SandForge 1.92.0 also
  replaces, in the texts, a phone, an IBAN or a card typed with no-break
  spaces, the record's own phone written with slashes or several spaces,
  and a first name beside an initial or in brackets beside the record's
  last name. SandForge 1.93.0 also replaces a card split by slashes, tabs
  or two spaces, run into the word that names it or written beside a phone,
  the record's own phone where its field writes it with a slash or an
  extension, or beside a second number, or the text runs it into a word, a US
  social security number
  beside another number, and the first name of a couple, "Dean and Jane
  Martinez"; it leaves an amount beside its currency, "12 500 000 EUR", and
  a placeholder typed for a name, "Unknown". Neither reads an object whole
  for its new rules. Under these, a delta configuration keeps these texts on
  the records that did not change as an earlier run wrote them, until **Run
  full next time** (Saved tab) writes them by the new rules; the first run of
  SandForge 1.95.0, which recognizes more fields and more phone numbers and
  reads the texts for the names of the other records, reads each object
  whole once and writes them too. So does the first run of SandForge 1.96.0,
  which also replaces, in the texts, the first or the last name alone of whoever the
  record is about, the last name of anyone after a title, a card run into letters or followed by four more digits,
  each number of a phone field that lists several, an address or a name in a
  link, encoded or cut in two, and the name whoever wrote
  in gave with their own address in any record's text. Under target wins, or
  newest wins where the target's change is the later, the run keeps the old
  text, and the simulation lists these texts in conflict at every run
  ([Personal data anonymized](sync.md#what-a-run-writes)). Since 1.96.0 a
  masking in place by the recognized personal fields (automatic) reads the
  same texts by the same rules, `Visit of Jane Doe` on a custom record among
  them (see below), and `Devis Lumiere Fictive` on an opportunity of that
  account. A template's own rules read the fields they name and no other: a
  rule **Redact** on the title of a contact gives it the names the run writes,
  and without one it keeps the person, or the company, it quotes. The
  verification of such a masking looks for the people in the other texts too
  (see [Verifying a masking](#verifying-a-masking))
- **Person accounts.** On the accounts of an org with person accounts, a
  template masks a person account's own fields as it masks a contact's: each
  of its Contact rules applies to the field the person account holds it in
  -- `FirstName`, `LastName`, `Salutation` and `Phone` under their own names,
  `PersonEmail` for `Email`, `PersonMailingStreet` for `MailingStreet`, a
  custom field as `__pc`, a part of a custom address as `__ps`
  (`Home__City__ps`) -- and the fields only a person account holds that
  the personal data detector names and no rule covers (a mobile or home
  phone, a birthdate) are overwritten as an erasure overwrites them. Field-level
  security on a contact's field hides the person account's too, and such a
  field refuses the run as a field the template names does,
  `MASKING_FIELDS_UNSEEN`, `--object Account` included; a contact's field that
  no person account holds, such as `Description`, masks nothing there -- GDPR
  Complete redacts the account's own `Description` instead (see above). Those
  rules mask person accounts only; a business account keeps its rules, a
  person account goes without a rule on `Name`, which the platform computes
  from its first and last names, and an org without person accounts is
  masked as before. The backup a run keeps first holds each account's kind, and a restore
  writes each back with the fields its kind holds. A run that names no
  object -- Apply, or the command line without `--object` -- masks Account's
  person accounts too, in an org that has them, when the template masks
  contacts: planned from its rules alone, the CCPA template, whose rules name
  Contact and Lead, masked every contact and left every person account
  unmasked. Its business accounts, which hold none of it, are neither counted,
  read nor kept in that backup. A run that masks both takes the contacts first, whatever
  the order you name them in, and tells what it wrote on a person as a contact
  from what someone types on their account before it comes to it: that is kept
  with the backup of both, and given back
- **Preview before Apply.** **Preview** reads the first five records of each
  object the template masks, in `Id` order -- the ones a run masks first --
  and shows each masked field as the org holds it beside the value Apply
  would write, masked in this window as Apply masks it. It writes nothing,
  so it asks no confirmation. An empty field stays empty, as Apply leaves it;
  an object the org will not read is listed with what the org said. What Apply
  would be refused for is said first, in the words of the refusal, and again
  in its confirmation: a field the org does not show, an object with no field
  left, and what the connected user may read and not edit (`CRUD_FLS_DENIED`),
  which `anonymize --dry-run` and an environment's plan refuse as well. A
  made-up name is the one Apply writes on the first object; on the next ones Apply may draw another for a
  record whose name an earlier record of the run took first. Apply cannot be
  undone unless it keeps the values first (see above) or a backup holds them.
- **Recognized personal fields (automatic).** The template `tpl-auto-personal` has
  no rule of its own: a run draws them from the org it masks, at Preview and
  in Apply's confirmation, from the [personal data
  inventory](#personal-data-gdprccpa) of its objects. It masks every field the
  detector names (by name, type or the values of the last records), people's
  first, middle and last names among them, every field the org classifies,
  and, besides, the names of companies (an account's name, a lead's
  company), an assistant's name, a suffix, the name an email was sent from,
  every part of
  an address (street, city, state, postal code, country, its coordinates),
  a birthdate under another name, the long texts and, since 1.96.0, the subject
  of a task, an event, a case or an email, every other text of one line (see
  below), a text its API name gives to a phone or an
  email address (`Tel__c`, `SMS_Number__c`, `Telefono__c`, `Correo__c`),
  whatever the last records show in it, and a phone, a social security, a passport, a
  card or a bank account number held in a Number field ([which
  fields](../forge-reference.md#recognized-personal-fields)). Each field gets the
  method the product gives a personal field, the one a template drawn from the
  org gives it: a name, an email or an address made up, each phone number a
  fictional one in the layout of its own, `06 39 98 XX XX` for `01 98 76 54 32`,
  where a template drawn from the org writes the shape alone, a postal code kept to
  its first two characters, a state, a country, a date or a number emptied, a
  person's number in a Number field made up, or emptied where the org takes each
  value once and does not require one, an identifier hashed, a long text
  redacted. Since 1.96.0 a phone number is one made-up number wherever the run
  meets it, however it is typed: `01 98 76 54 32` on a contact, `0198765432` on
  another record and `+33 1 98 76 54 32` in a description become
  `06 39 98 XX XX`, `063998XXXX` and `+33 6 39 98 XX XX`, the same four digits
  at the end of each. A restore of the backup gives the number back as it was. An address an admin added to a contact, a
  lead or a person account, `Home__c`, takes the made-up address of that
  person as their mailing one does, and is looked for in their texts. A
  checkbox that says something of a person by its name, its label or the
  org's classification, a disability declared for one, is unticked. One that
  says what the person chose is left as it is, since unticking it would say
  they chose otherwise: an opt-out or another refusal, in English or in French,
  and a checkbox the org alone classifies that speaks of a consent or an
  objection. The card and the command line name those.
  **The texts of one line** no rule above names -- the name of an opportunity,
  of a contract or of a custom record, a title, a reference, the place of an
  event, an encrypted field the user reads unmasked -- each take a Redact rule too,
  listed with the others, which reads them as the short texts of a copy are
  read (see above): the full names of the people the record points at, its own
  names, an email address, a phone number, an IBAN or a card are replaced
  where they stand, and an order number, a product's reference or a code
  stays. A record where it finds nothing is not written. The subject of a
  task, an event, a case or an email is read as the long text below it, one
  that holds an address or a number in the last records among them: it is
  no longer replaced whole. A text a write finds records by, an External ID or
  a unique field, is left as it is whatever it holds, and named before the run
  (`keysLeft` of `automatic` under `--json`): what the verification finds there
  counts as left. Classify it as personal in Setup (Compliance Categorization)
  to have it emptied, or made up where the org requires a value: a later upsert
  on it no longer finds the record. An encrypted one the org shows the connected
  user masked is left and named too (`encryptedLeft`): give that user View
  Encrypted Data to have it read. A
  company is looked for in the texts of its own record alone: `Acme - 1200
  lamps` stays on an opportunity whose account is renamed.
  The Id, the lookups, the other checkboxes, the
  dates the platform stamps, the amounts and what the org computes stay as
  they are. The card lists the rules once read, each `Object.Field` with its
  method, as the command line does before its question, and what they leave: a field field-level security hides from you
  is not read, so not masked — one the org classifies is named, and so is the
  first or the last name of people, which a text may then still say, with the
  access to give (Read and Edit) —, a personal
  field no run may write is named, and so is an object the org would not
  read. **An object whose classification the org refuses to give stops the
  masking** since 1.96.0, before its first write: a field its admin alone
  classified, a `Badge__c`, cannot be told from any other there, and it kept
  its value under a run that said it masked every record. The page names the
  objects with the org's answer and asks before it goes on; the command line is
  refused, `CLASSIFICATION_UNREAD`, exit code 1, its dry run too, until
  `--accept-unread-classification Contact` names them, and masks there what
  SandForge recognizes by itself. An object of which the run masks no record is
  not concerned, nor is a template of written rules, which reads no
  classification. An org that answers with no field of an object is taken as one
  that refused: every object has fields. Give the connected user View Setup and Configuration to have
  those fields masked. In the panel it masks the objects the other templates mask (Contact,
  Lead, Account, Opportunity, Case), since 1.96.0 the tasks and the events,
  whose subjects and texts are written about these very people, and the
  objects of the org a run may
  write where the org classifies at least one field, each said "classified
  by the org": they are found by a read of `FieldDefinition` by `IN` lists of
  objects, two statements (compliance groups, sensitivity levels) for up to
  200 objects. **A search the org refuses stops the masking too** since 1.96.0:
  an object its admin alone classified would be left whole, its name said
  nowhere, and the run ended a success. The page asks before it goes on without
  it; the command line is refused with the same code, its dry run too, even when
  no object the templates mask holds a record. No object is accepted by name
  there, as none is known: give the connected user View Setup and Configuration,
  or name the object to mask, one a run, with `--object`. Such an object is said masked only when a rule masks a field of it:
  one whose classified fields field-level security hides from you is said
  "classified by the org, nothing it can mask", with the access to give
  (Read and Edit on those fields, in a permission set), and so is one whose
  personal fields no run may write, or that the org would not read. One the
  org describes without a single field is among those it would not read, here,
  in the personal data inventory and in an erasure that overwrites, which leaves
  the object out and says so: give Read and Edit on its fields. The
  Backups tab backs up those objects too. The tasks and the events go with the
  others: counted before the run, the archived and the recurring ones among
  them, kept in the backup or in its slices, held to its bounds; one the org
  refuses to change is named by its Id and stops nothing, and a user who may not edit
  them masks the other objects, theirs named as fields no run may write.
  The command line's `--object` names another object. **The org's other objects
  are named, not masked**: those that hold records and a personal field this
  masking covers, an invoice with an address, the comments of a case, or a text
  of one line on records tied to a contact, a lead or a person account, the
  name of an asset, the largest first with the org's own figures of their records, before the run and
  as it ends (`otherObjects`, `otherObjectsNotRead` and `otherObjectsUnread` of
  `automatic` under `--json`), with the line that masks one,
  `sandforge dataops anonymize --org <alias> --object <ApiName>
  --anonymize-everything`. None is masked unasked: a package may keep its
  settings in a long text, so read first the fields its dry run lists. The
  figures of every object take one request; the 25 that hold the most records
  are then described, a request each, and the others are counted, their fields
  not looked at. The users are none of them: their number is said (`users`), and
  no masking writes them. A command given `--max-requests` keeps its requests for the
  masking and does not look for them, which it says. The rules Preview showed are those Apply masks with; a run that
  ends forgets them, and the next one reads the org again; so does an Apply
  more than an hour after they were read, and a pipeline's step always. An
  Apply whose rules are then others than those shown last masks nothing,
  `MASKING_RULES_CHANGED`, exit code 1 on the command line, and names what
  differs: the card lists the new ones, and Apply again masks with them. A run
  that stops keeps its rules with where it stopped, for its resume alone, which
  masks the objects it began with -- not the tasks and the events, of a run of
  1.95.0 or before, which it names --:
  every other run masks with the rules of the day. The Masking tab lists the
  kept ones beside **Resume where it stopped**, under those of the day, and each
  confirmation names the fields its own act overwrites. A resume says, before you
  confirm it, the fields personal in the org since that run began, which it
  leaves as they are and a new run masks, with the texts it reads for names and a
  new run would replace whole, a job title classified as personal since; it says
  them again as it ends
  (`recognizedSince` in `--json`), and so does the verification of that
  masking, whose verdict then speaks of the fields it masked alone. It is listed by
  `sandforge dataops templates`, run with `--template tpl-auto-personal` or
  `--anonymize-everything`, and has no file to export. The command line takes
  it too when `SANDFORGE_ANONYMIZATION=everything` is set and the line names no
  rules: `--template` or `--rules` goes first, only the fields its rules name
  are masked, and the command says so. A mask resource of
  `sandforge.yaml` does not take it, its rules being the org's of the day. In
  the mode `everything` of `sandforge.anonymization.mode` ([Anonymize
  everything by default](../faq.md#anonymize-everything-by-default)) it is the
  template picked until you pick another; the run's answer, `--json` included,
  says `anonymizationMode: everything`, and the audit trail keeps it. The
  first Preview or Apply asks the question while the setting is unset: answered
  yes, Preview shows this template, and Apply stops on its confirmation, whose
  rules are now these.
- **Your own templates.** **Create Template** opens an editor on the rules of
  the template on screen, or on none: change a rule's field or method, add or
  remove rules, name the set and save it. A rule names its field as
  `Object.Field`, one rule per field, and uses any of the methods: Fake, Mask,
  Hash, Nullify, Shuffle, Preserve format, Constant, Truncate or Redact, which
  says beside it what it replaces in a text. Constant
  asks for the value it writes, which goes on one record alone in a field the
  org holds unique ([Masking](#masking)), Truncate for how many characters it keeps
  (1 to 255) and from which end, and the template cannot be saved while one
  is missing; a rule it starts from keeps its own -- the placeholder URL of
  Sandbox Data Scrub, the first three digits HIPAA keeps of a postal code. A
  name another template already goes by is refused.
- A saved template is kept in extension storage on this machine, listed after
  the ones that ship, marked as saved, and applied like them. It can be deleted,
  once no run of it in slices is left open; a template that ships cannot.
- **What a template leaves.** Beside the template on screen, **Find the fields
  it leaves** runs the personal data inventory (see
  [Personal data](#personal-data-gdprccpa)) over the objects the template
  masks -- Account too, in an org with person accounts, when its Contact rules
  mask a person account's fields, as a run plans it -- and names, object by
  object, the personal fields no rule of it masks: those the detector finds, a
  text or a Number field named for someone's phone, address or number
  (`Tel__c`, `Mobile__c`), a checkbox that says something of a person,
  the parts of an address, down to its state, country and coordinates, and
  those the org classifies in Setup, whatever their names. A field the
  org classifies that field-level security hides from you is named apart,
  classified by the org and hidden from you: no rule is proposed for it, nor
  added to a copy, since a rule cannot mask it until you can read and edit
  it, and the editor says so. When the org refuses the read of its
  classification, the first line says for which objects the list is not whole,
  since a field that only the org classifies is not in it, and so does the
  editor above the rules drawn from it; `--dry-run` ends on exit code 3 then,
  since 1.96.0, unless a run would be refused, which is 1. A field a person account holds that its
  Contact rules mask there, or that the run's own detection overwrites, is
  not named; that detection reads neither the words of an API name alone nor
  the classification, so a `Tel__pc` no rule masks is. It is a read: a describe and the last 200 records of each
  object, at most 10 objects, and the Tooling read of the classification,
  the requests counted; Preview runs it
  too, and Apply never does: Apply masks what the rules name. **Add them to a
  copy of this template** opens the editor on the template's rules and one
  more for each field it leaves, the method proposed for its kind (below); a
  field a run cannot write -- a formula, a field the connected user may not
  edit, or one the org requires a value in that no method writes -- gets no
  rule, and the editor names it. `sandforge dataops anonymize --dry-run` says
  the same fields, each with the rule a copy would add.
- **A template drawn from the org.** **From this org…** asks for up to 10
  objects, runs the inventory over them, and opens the editor with a rule for
  each personal field it found; Personal data's **Build a masking template
  from these fields** opens it on the inventory just read. The method
  proposed for each field is one the run already writes: Fake for a name, an
  email and an address; for a phone, Fake where the made-up person has a
  number for the field (`Phone`, `MobilePhone`, `HomePhone`, and a person
  account's), in an area code no one is given, and Preserve format elsewhere,
  every digit a zero, the shape a validation rule reads kept; Truncate keeping
  the first 2 characters of a postal code, the region alone; Hash for an
  identifier (a social security, passport or national number, a card, an
  IBAN, a bank account), or Mask, every character, in a field shorter than the
  39 characters a digest takes; Redact for a long text, the personal data it
  holds replaced and the rest kept; Nullify for a state or a country, a date,
  a number, a checkbox, which it unticks, a picked value, a special category (a gender, a religion…) and
  health data, a long text of them too, which is personal as a whole and
  which Redact would leave. Nothing is saved before the editor's Save: read
  each method, name the template and save it.
- **Export and import.** **Export…**, on any template, a shipped one too,
  writes it to a JSON file through the Save dialog: `{ "name": …, "rules":
  [ … ] }`, each rule its `fieldPattern`, its `ruleType` and, for a Constant, a
  Mask or a Truncate, its `config`. No description, and never a salt. The
  file is what `sandforge dataops anonymize --rules <file>` reads as it is --
  the file of a template that ships, unchanged, runs that template; changed
  and still under its name, it is refused, as a name another template goes
  by, until the file names it otherwise -- and its rules go under a
  `masking:` set of `sandforge.yaml` as they are.
  **Import…** reads such a file -- or a file of rules alone, named after the
  file, as `--rules` names it -- and saves it as a template of yours, held to
  what the editor saves: a file holding a rule wrong, a key beside its
  `name` and its `rules`, or a setting written beside a rule's `config`, is
  refused, `TEMPLATE_FILE_INVALID`, each such rule
  named by its number and its field, a salt said for what it is -- no
  template carries one, the run draws its key -- and nothing is saved. A rule on
  the users, or on what sets up the org, is refused too, `OBJECT_NEVER_MASKED`;
  `--rules` and a `masking:` set of `sandforge.yaml` refuse them the same
  way. A dry run of `--rules` saves nothing either: it says the name a run
  saves the rules under, and the saved template of that name a run replaces. A name another template already goes by is not
  refused: the template is saved as `GDPR Standard (2)`, the first number
  free, and the page says the name the file gave, so the export of a
  template that ships imports back. `sandforge dataops templates` lists the
  templates `--template` names, those that ship and then those of the store,
  and `templates --export <id> --out <file>` writes one, on stdout without
  `--out`; `--json` on both. It reads no org.
- **The masking as code.** Under a run's result, the line that masks the org
  again from a terminal, a dry run first, is shown and copied with **Copy the
  command line**: `npx sandforge dataops anonymize --dry-run --org <alias>
  --template <id>` for a template that ships, `--rules <name>.masking.json`
  for one of yours, which **Export…** writes, `--anonymize-everything` for
  the automatic one. **Copy as a sandforge.yaml resource** copies the mask
  resource it is: a template that ships by its id, one of yours as a set of
  the file's `masking:` holding its rules, no salt among them. The automatic
  one has no resource: a mask resource does not take it. Both go to the
  clipboard: SandForge never writes your `sandforge.yaml`. An org with no
  alias of its own is `<alias>` on the line, never the username SandForge
  keeps for it, and the result says to give it one with
  `sf alias set <alias>=<username>`.
- **Reproducibility.** No template carries a salt, neither those that ship
  nor those you save: a salt written into a template is readable by anyone
  who has the template. Every rule, a hash included, draws from a key the
  window generates when it starts, so two runs in one window mask a record
  identically and the next window masks it differently. A run keeps that key
  while it can be resumed, in the editor's secret storage or in the store of
  the command line, and with it the addresses and the numbers it gave, each
  under a digest from which none of the org's reads, in a file only its owner
  reads.
  Since 1.96.0 its resume, in any window or command line on the same store,
  gives the same address the same address, the same number the same number
  and the same value the same digest. Both are deleted once the run ends with
  nothing left to resume, is given up, or once the snapshot its resume needs
  is deleted; a run in slices keeps them until its set ends (see
  [Stopped, resumed, given up](#stopped-resumed-given-up)). A run stopped by
  an earlier version kept neither: its resume masks what is left with the key
  of its own window.

#### What a masking leaves in the records tied to it

A masking of the contacts alone leaves their names in the emails they received,
in the description of a task, in the web form of a case: no rule named those
objects. Since 1.96.0 it counts the records of other objects tied to those it
masks -- the tasks and the events with a contact or a lead, or about a record
masked, the cases of a contact or an account, the emails exchanged with them,
about them or on their cases --, and says that they keep what they hold: before
Apply, in a dry run, in a pipeline's simulation, and as the run ends (`tied`
under `--json`). The line that masks them follows.

- **Tasks, events and cases**: the template **Recognized personal fields**, or
  `sandforge dataops anonymize --org <alias> --anonymize-everything` with no
  `--object`, masks them in one run with the people they name, and finds those
  names in their texts. Once the people were masked alone, they are named
  otherwise: restore the values that run kept first, then mask everything in
  one run. A run that kept none, **Keep the values first** unticked, leaves
  nothing to restore, and no masking finds those names in the texts any more:
  correct them by hand, or make the copy again, anonymized
- **Emails**: Salesforce lets no one change an email that was sent or received.
  Delete the emails of the org, all of them, on **Emptying** or with
  `sandforge empty --target <alias> --objects EmailMessage`, whose `--dry-run`
  says what goes with them and `--yes` deletes them, or make the copy again,
  anonymized
- **What it counts.** One or two counts an object, before the run writes when
  it is held to a filter, as it ends otherwise; the counts of the preview serve
  the run that follows it within the hour. A record two lookups reach may be
  counted twice: the number is then the greater of the two, said "at least".
  A count the org refuses is named with its code, beside the number of those it
  did count: an object of which none was found is then said "not counted
  whole". The ways above are given for records known to be there alone, and the
  emails of an org that has none are not named. A run held to a number of
  requests makes them with what it leaves of them, and says when it does not
- **An org slow to count them.** The Masking tab waits two minutes for what a
  masking changes, and says there what failed, with **Retry**. Of these two
  minutes it gives 45 seconds to the counts of tied records: past them, each is
  said not counted (`COUNT_TIMED_OUT`), the rest of the tab is drawn, and the
  run says the counts that came meanwhile

### The names read in a text

A run that anonymizes everything -- a clone, a Sync, an Autopilot plan, a frozen
dataset, a checkpoint's replay, a masking by the automatic template -- looks in
each text for the people it holds and for those the text's record points at.
Since 1.96.0 it finds them in more forms than a first and a last name side by
side. **Verify the masking**, **Verify the values** of a clone and the control of a
frozen dataset look for them by the same reading: a form a run replaces, they
count when one is left. A run in `standard` reads no text for them, and a Redact
rule of a template you write looks for its own record's names, and for those the
masking writes over, side by side or alone, and in none of the other forms below.

In the examples, the run writes Alex Ashbury on the record of each person.
**In any text**, whoever its record is about:

| What the text writes                                                                                                                              | For example                                                                                                      | Becomes                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| each name under its own label, in either order, as a web form, a JSON, an XML or a CSV writes them                                                | `Last name: Dupont, first name: Marie`                                                                           | `Last name: Ashbury, first name: Alex`                                                                           |
| the first name under "name" where another label says the last one, and past what a form says beside a label                                       | `Name: Marie, last name (required): Dupont`                                                                      | `Name: Alex, last name (required): Ashbury`                                                                      |
| each in a column or a row its heading names, whatever columns stand between the two                                                               | `<tr><th>First name</th><th>City</th><th>Last name</th></tr><tr><td>Marie</td><td>Lyon</td><td>Dupont</td></tr>` | `<tr><th>First name</th><th>City</th><th>Last name</th></tr><tr><td>Alex</td><td>Lyon</td><td>Ashbury</td></tr>` |
| each in its cell, where the last name is no word nor a first name                                                                                 | `Marie;Dupont`                                                                                                   | `Alex;Ashbury`                                                                                                   |
| a nickname, a middle name, a patronymic or a particle between the two                                                                             | `Marie "Mimi" Dupont`                                                                                            | `Alex Ashbury`                                                                                                   |
| the two names around a number, a role, a day, a town or a note in brackets, which stays there                                                     | `Marie (order 4417) Dupont`                                                                                      | `Alex (order 4417) Ashbury`                                                                                      |
| another last name joined to theirs                                                                                                                | `Marie Dupont-Hahn`                                                                                              | `Alex Ashbury`                                                                                                   |
| one of the last names the record holds, or theirs without its particle, its `Jr.` or its note in brackets, for Lucía Ferrándiz Oquendo            | `Lucía Oquendo`                                                                                                  | `Alex Ashbury`                                                                                                   |
| a last name without its apostrophe, its space or a letter a keyboard lacks, for Conor O'Rourke and Elif Yıldırım                                  | `Conor ORourke, Elif Yildirim`                                                                                   | `Alex Ashbury, Alex Ashbury`                                                                                     |
| the whole name typed in the last name field, its first name left empty, for Astrid Lindqvist                                                      | `Astrid Lindqvist called`                                                                                        | `Ashbury called`                                                                                                 |
| either first name of a couple held as one contact, Odile & Marc Vasseur                                                                           | `Marc Vasseur`                                                                                                   | `Alex Ashbury`                                                                                                   |
| a name with the ending its sentence gives it, in Russian, Ukrainian, Polish or Greek, for Łukasz Wiśniewski                                       | `Umowa dla Łukasza Wiśniewskiego`                                                                                | `Umowa dla Alex Ashbury`                                                                                         |
| the same of someone of Poland in a text that writes no letter of its language, both names ended alike, for Jan Nowak                              | `RE: Janem Nowakiem`                                                                                             | `RE: Alex Ashbury`                                                                                               |
| a name with a letter joined before it, or its vowel points, in Hebrew or Arabic, for יעל כהן                                                      | `ליעל כהן`                                                                                                       | `לAlex Ashbury`                                                                                                  |
| a name right after an escape of a payload, a number or a word                                                                                     | `Ref\nMarie Dupont`                                                                                              | `Ref\nAlex Ashbury`                                                                                              |
| a last name alone after a title, a rank or a profession, or the Mr and Mrs of Polish, Czech, Russian, Ukrainian, Greek, Turkish, Arabic or Hebrew | `Capt. Dupont`                                                                                                   | `Capt. Ashbury`                                                                                                  |
| a login where a link gives an address, or after the tool it is of                                                                                 | `skype: mdupont`                                                                                                 | `skype: aashbury`                                                                                                |
| a page named without its `https://`                                                                                                               | `linkedin.com/in/marie-dupont`                                                                                   | `linkedin.com/in/Alex-Ashbury`                                                                                   |
| the two names in a link, side by side or each under the name of its answer                                                                        | `https://acme.example/?first=Marie&city=Lyon&last=Dupont`                                                        | `https://acme.example/?first=Alex&city=Lyon&last=Ashbury`                                                        |
| tags written as text, or the mark of a note, within the name                                                                                      | `Marie &lt;b&gt;Dupont&lt;/b&gt;`                                                                                | `Alex &lt;b&gt;Ashbury&lt;/b&gt;`                                                                                |
| a header of an email cut in parts                                                                                                                 | `filename*0="CV Marie"; filename*1=" Dupont.pdf"`                                                                | `filename*0="CV Alex Ashbury"; filename*1=".pdf"`                                                                |

A name that the length of its field cut, "Marie Dup" at the very end of a text as
long as its field, is replaced too, from three letters of what is cut; anywhere
else, "Marie Dup called" stays.

**In the texts about them** more is replaced: a first name alone, a last name
alone, and what may be another's anywhere else. These are the texts of their own
record, of a record that points at them, and, one record further, of a comment, a
task, a post or an email on their case, whether the run copies the case or not.
Someone who is a record of a custom object is one of them, a patient or a tenant
([which objects](#masking)): a lookup that may name any object, as the one of a
task, leads to those of an object called a person, `Patient__c` or `Tenant__c`.

| About whom                                                                                             | For example                     | Becomes                         |
| ------------------------------------------------------------------------------------------------------ | ------------------------------- | ------------------------------- |
| Marie Dupont                                                                                           | `Marie and Paul Dupont`         | `Alex and [REDACTED] Ashbury`   |
| Marie Dupont, each name in its cell or on its line                                                     | `<td>Marie</td><td>Dupont</td>` | `<td>Alex</td><td>Ashbury</td>` |
| 王伟, a full name written in one, in Chinese or in Korean                                              | `王伟来电`                      | `Ashbury Alex来电`              |
| 田中美咲, a first name alone in a script with no capitals: Arabic, Hebrew, Japanese, Chinese or Korean | `美咲より連絡`                  | `Alexより連絡`                  |
| Владимир Зуев, a name with its ending, alone                                                           | `Письмо Владимиру`              | `Письмо Alex`                   |
| Help Desk, a contact typed for a service, a room or a document, with its capitals                      | `Help Desk called`              | `Alex Ashbury called`           |
| Ana White, whose last name is a word, where it stands as a name                                        | `White called again`            | `Ashbury called again`          |

**Left, and listed to read again** by **Verify the masking** and **Verify the
values** ([To read again](#verifying-a-masking)), never by the control of a frozen
dataset, a Sync, an Autopilot plan or a replay, which list nothing: what may be
someone's name, and that nothing proves is.

| Whose text                                                                                          | For example                     |
| --------------------------------------------------------------------------------------------------- | ------------------------------- |
| someone else's, each name in a cell or on a line of its own                                         | `<td>Marie</td><td>Dupont</td>` |
| someone else's, others between the two in one row that no heading says, the last name being no word | `4417;Marie;Lyon;Dupont`        |
| someone else's, each name under a label that says neither, the last one being no word               | `Client: Marie; owner: Dupont`  |
| someone else's, the names joined to other words                                                     | `CV-Marie-Dupont.pdf`           |
| someone else's, a last name two people share                                                        | `Marie and Paul Dupont`         |
| someone else's, a third word between or after the two                                               | `Marie Hahn Dupont`             |
| someone else's, a full name written in one, for 王伟                                                | `王伟来电`                      |
| someone else's, two words that may be someone, for a contact named Green Field                      | `Green Field`                   |
| someone else's, a title that is a word before a name that is one, for Ana Price                     | `General Price`                 |
| someone else's, a last name that is a word with another word joined to it, for Ana Price            | `Ana Price-Match offer`         |
| Ana White's own, the word where it may be the name                                                  | `a White shirt`                 |
| Ana White's own, the word before an answer, as a call is written down                               | `White: no, she refuses`        |
| Nancy's own, a town                                                                                 | `Livraison à Nancy`             |
| Marie Dupont's own, a last name alone in a link, or spelled a letter at a time                      | `D U P O N T`                   |

**Left, and listed nowhere**: read the texts before you share the copy.

| Whose text                                                                                             | For example        |
| ------------------------------------------------------------------------------------------------------ | ------------------ |
| someone else's, a first or a last name alone                                                           | `Dupont called`    |
| anyone's, the name of a street or a code                                                               | `rue Dupont`       |
| anyone's, a contact typed for a service in the text of anyone else, or in lower case                   | `Help Desk 4417`   |
| Ana White's own, the word a label, an amount, a date or a phrase says                                  | `Colour: White`    |
| anyone's, the endings of any other language, Czech or Finnish, and the name of a family, for Jan Novák | `Panu Novákovi`    |
| anyone's, base64 no header announces                                                                   | `TWFyaWUgRHVwb250` |

A whole name held in a field takes one made-up name wherever it stands, since
1.96.0: the web name of a case, `SuppliedName`, the sender of an email,
`FromName`, a contact's `AssistantName`, or a `Manager_Name__c`, that names someone
of the run takes what the run writes on their record, and so do the texts beside
it. A masking in place looks these people up in the org by their name, in a
request more for each object of people and each batch of records it masks.

### Masking in slices

A backup holds at most `sandforge.backup.maxRecordsPerObject` records of an
object, 50,000 unless you set it and 1,000,000 at most, and so does the backup
a masking run keeps first. An object holding more is masked in slices: up to
that many records each, consecutive by `Id`, each backed up just before it is
masked, and masked from that backup's file rather than from a fresh read of
the org, so that a record created after its slice was backed up is never
masked without a copy. What someone changed on its records in between is read
from the org, a page before they are masked, and kept with the backup. The slices of a run make a set, which Restore puts back
whole or a slice at a time. The run writes over REST, 200 records a call, and
sends no Bulk API batch.

#### Asking for it

- **Apply's restore check plans it.** When an object the template masks
  holds more records than one backup does, the check adds an **In slices**
  column, each object's slices, and what the run would take:
  its requests -- the backups' pages and the org's clock before each slice,
  the updates, before each page of 2,000 records the read of those changed
  since the backup, the reads of whom the texts of each update are about, where
  the run masks people's names too, the reads of what an active duplicate rule
  wrote after each slice, and the counts of records before and after -- against what
  the org has left today, unless that could not be read, said to fit, to
  come close, or to pass it, which is no refusal: the run then goes as far as
  the day allows, stops between two slices, and Resume carries on; no Bulk
  API batch; the disk the slices'
  backups take on this machine, and what is free there; and about how long it
  runs. An object the org gives up counting (`QUERY_TIMEOUT`,
  `OPERATION_TOO_LARGE`) is planned on the org's own figure of its records,
  said to be approximate: a run in slices reads by `Id`, and needs a count
  only to plan
- **The confirmation asks for it.** With **Keep the values first** ticked,
  Apply's confirmation shows that plan above a box, **Mask in slices, each
  backed up just before it is masked**, unticked: **Confirm** waits until it
  is ticked, and names the objects that need it. The confirmation says too
  that a slice that cannot be backed up whole stops the run there, the slices
  before it staying masked with their backups, and what the run's hold on the
  org covers (below). Unticked **Keep the values first** takes no backup and
  no slice: the run masks every record with no way back, as before
- **Refused before Production Guard is asked**, nothing masked: an object
  that would take more than 2,000 slices (`SLICES_EXCEEDED`), with the
  setting to raise; a disk that has less free than the plan's backups take
  and a tenth more (`SLICE_DISK_SHORT`), with what makes room; a run of the
  template still open on the org (`SLICE_RUN_OPEN`, below). Then the run reads
  what the org runs, asks Production Guard on every record it would mask,
  and takes its mute's lease, as any masking does

#### What a run in slices does

- **A slice after the other.** For each object, then each slice, the run
  checks that the slice would not take the org past 95% of its daily API
  requests, the rest being its integrations', and that the disk has room for
  it; reads the org's clock; backs the slice up, page after page as a backup
  reads;
  then masks its records from that backup, 200 a call, asking the org before
  each page of them which changed since: the values these hold now are kept
  with the backup, then masked. The progress says the
  slice and its step: _Backing up Contact, slice 2 of about 4_, then _Masking
  Contact, slice 2 of about 4, records: 412,000 of 1,000,000_. The slices'
  backups are not listed one by one in the activity feed or in Live
  Operations: the run is, with its progress
- **Each slice, its own duplicate rules and people.** As a slice ends, the
  run reads what the active duplicate rules wrote for its records (see
  [Masking](#masking)), then forgets the people it made up for them,
  keeping how many times each name was given: what it holds in memory is one
  slice, never the object
- **A slice the org will not read in time** (`QUERY_TIMEOUT`,
  `OPERATION_TOO_LARGE`) is read again halved, three times at most and never
  under 100 records, and the size it was read with is kept with the slice and
  shown beside its records. Past that, the run stops there,
  `SLICE_READ_TOO_HEAVY`, nothing of that slice masked, and says how to go on:
  resumed, it takes that slice again, and if it stops there again, the run is
  given up first -- a new one of the template is refused while it is open --
  then the object masked again with a lower setting, or from the command line
  with a filter on an indexed field. A slice whose
  backup fails for any other reason stops the run the same way. Either way,
  the slice's backup is not kept, and the next run takes the slice again
- **Deleted since its backup.** A record the org answers as deleted
  (`ENTITY_IS_DELETED`) when its slice masks it is counted as deleted since,
  neither refused nor left; a restore brings it back from the recycle bin, as
  it does any record deleted since a backup
- **Created during the run.** Once every object was read to its end, the run
  counts the records past the last slice, and, in each range a slice had
  masked, those created since an hour before that slice was read, by the org's
  clock, that no slice holds: two requests an object, and where some are that
  recent, one more per 2,000 of them, whatever range they are in, to tell by Id
  those the slices hold, and another where one is held by none. The plan counts
  that check as if every record were that recent, as a load just before the
  masking makes them. No backup holds these, and they were not
  masked. The hour is for a load or a trigger already at work, as in a run of
  whole objects. Of these, a record whose masked fields are all empty, or hold
  only what a masking writes, is not counted. The result says how many there
  are, and how many the user the run writes as created (`createdByRunUser` in
  its `--json`), the run ends partial, and Resume masks them, each such range a slice of
  its own, marked late, backed up first. A count the org refuses is said with
  the object, as records that may have been left: the run ends partial, exit
  code 3 on the command line, its set open (`slices.lateNotCounted`), and Resume
  counts them again and masks those it finds. It does not find a record loaded
  with a creation date set in the past, nor one whose transaction had been open
  for more than an hour as its range was read: stop such a load first
- **What it says at the end.** One row per slice -- the records its backup
  holds, masked, refused, deleted since, and its state -- then the records
  created during the run, and **Open the set in Backups**. A run that stopped
  between two slices says why, under those rows. A slice is **Gone
  through** once each of its records was sent: those the org refused keep
  their values, and are counted beside it (`state` stays `masked` in the
  `--json`). A run that left
  nothing ends its set, and forgets its key. The audit trail records each run
  once, its details naming the set, the records a slice holds and the slices
  that run masked, and the page notifies how the run ended

#### Stopped, resumed, given up

- **Left open.** A run stopped part way -- cancelled, the org's day, a slice
  not backed up, the disk, the window closed -- leaves its set open on this
  machine. While it is, Apply of that template on that org is greyed, the
  reason beside it, whatever objects or filter it would be given; a
  pipeline's Anonymize step with that template is refused too
  (`SLICE_RUN_OPEN`)
- **Resume the run in slices** carries it on, in this order: the records of
  an update whose answer never came, read back by `Id` as any resume reads
  them; the records the org refused, which each slice keeps beside its
  backup, however many, and those put back since a slice masked them; the
  rest of the slice it stopped in, from its
  backup's file past the last record it handled; then the records created
  late and the slices it did not reach, each slice backed up first. A run
  whose template's rules changed since cannot be resumed, nor one a slice of
  which it still writes lost its backup's file, or part of it: the tab says
  which and offers Abandon alone, and a new Apply masks every record again
- **Its key.** The run hashes, and draws its people, with a key kept in the
  editor's secret storage until the set is done, given up or deleted: a
  resume, in another window too, gives the same address the same digest
  and the same record the same person. The key adds nothing to what the
  machine holds already: the slices' backups hold the values unencrypted. A
  resume that does not find that key is refused (`SLICE_KEY_LOST`), nothing
  masked: give the set up, restore it if its values are wanted back, and
  mask again
- **Abandon the run** asks first, then gives the set up: nothing more is
  masked, and no resume carries it on. The slices it masked stay masked,
  each with its backup, which **Restore…** puts back until the retention deletes
  them; the records no slice reached keep their values. Its key and its
  checkpoint go: a new Apply masks with another key, and the same address
  gets another digest. Abandon writes nothing to the org, and is refused
  while the run still goes in this window
- **Its template stays until then.** A saved template is not deleted while a
  set of it is open, on whatever org (`SLICE_RUN_OPEN`): the refusal names the
  set and the org. Resume the run to its end or abandon it, then delete the
  template
- **Its hold on the org lives in this window alone.** From its first backup
  to its end, the run holds the org's backups and restores in this window, so
  that no restore writes the values back over a slice said masked: another
  backup or restore of the org started there is refused. The hold is kept in
  memory, by this window: a restore from the command line or from another
  window is not held off. Start none until the run ends

#### Restoring and keeping a set

- **One row a set.** The Backups tab lists a set on one row, whatever its
  slices -- what took it, a masking run or a backup, when, its slices and
  records, any filter it was held to and where it stands, **Open**, **Done**
  or **Given up** -- and shows its slices, each with its records and state:
  opened on the set a masking run's **Open the set in Backups** names
- **Restore all** puts back every slice not restored yet, **Restore slice
  _k_** that slice alone, again if it was. The question names the org, each
  object with its records, what the org runs as they are written back, and
  about four requests per 200 records of each slice -- the recycle bin looked
  into, the org's values read, the write, the write read again -- three with
  **Write every row of the backup back**, no Bulk API batch. Each slice then goes
  back in order, from its own backup, the object masked last first, the way a
  backup's restore goes -- the
  records deleted since brought back from the recycle bin, only the rows that
  differ written -- under one read of what the org runs, one Production
  Guard question and one mute for the whole. A slice counts as put back once
  the org holds every row of it as the backup does: stopped part way, or with
  rows the org refused or holds otherwise after the write, the same **Restore
  all** takes up the slices left and writes the rows that still differ; with
  **Write every row of the backup back** ticked in its question, it puts every
  slice back again. A
  set whose every slice was put back already says when, and writes nothing
- **Person accounts: accounts before contacts.** A person account and its
  contact are one person, with one name, email and phones: the object masked
  second was backed up once the first was masked, and its backup holds the
  masked ones. **Restore all** puts the object masked last back first, so the
  values from before go last. A slice of it restored alone, or once the other
  object's slices were put back, leaves them masked: the result says so, and
  names the slices to restore after it. The backup of a run of whole objects goes
  back in that order too: what someone typed on the person between the two
  maskings, kept with the contact, goes last
- **A masking set still open is not restored**: resumed, its run would mask
  again what a restore puts back. Resume it to its end, or abandon it, first
- **Another backup restored while a masking set is open** puts its values
  back as it always does. The records that set had masked, or that come back
  from the recycle bin among them, are noted slice by slice before they are
  written, unless only fields it does not mask are put back: the result of
  the restore says how many, the Masking tab and the dry run of the resume
  say them too, and the resume masks them again with the key they were
  masked with. Of a set held to a filter, a record back from the recycle bin
  that none of its slices holds is not masked by the resume, as nothing says
  whether the filter keeps it: the result counts them, and a new run with
  the same filter, once the set is done, masks those it keeps. A disk that
  cannot keep that note stops the restore before it writes them
- **Retention.** A set is never one of the ten backups of an org
  `sandforge.backup.maxCount` keeps: it goes whole -- its slices, its
  manifest and its key together -- once `sandforge.backup.maxAgeDays` days
  passed since it last moved. The set of a masking left open stays, whatever
  its age, until that masking is resumed to its end or given up; one that no
  resume carries on goes. **Delete the set** deletes it
  whole, of a masking left open once its box says it may no longer be resumed; a slice is never deleted alone (`SLICE_DELETE_ALONE`)
- **No export.** **Export** on the Backups tab writes a backup that is no set;
  nothing writes a set's slices to one file
- **Apply's restore check sets a set apart.** The latest backup it counts
  is one that is no set; a set that is over and holds more of an object is
  named with its date, and its records are not said lost. One left open is not
  counted there: the run it is of is resumed or given up first
- **The editor and the command line keep their own.** As their backups, the
  panel's sets live in the editor's storage, the command line's in its store:
  a set taken by one is not listed by the other, and a run is resumed, given
  up and restored where it began

#### Several maskings may wait

A masking that stopped, or that read every record and was refused some, is kept
by its org, its template, its objects and its filter. Masking anything else -- another object, another filter, another
template -- changes nothing of it: it stays listed until it is resumed or
given up. The records it left keep their values until then, unless another
masking has gone over them since, which the number it left does not know.

- **Where they are listed.** The Masking tab lists each masking of the org that
  stopped, with its objects, its filter, the template, how many records it left
  when that is known, and two ways out, **Resume** and **Abandon**, whose
  questions say its filter again, as when a pipeline gave it. Of one killed
  or cut off during a write, it says how many records the org may still mask, and
  until when; so do the question **Abandon** asks and what it ends on, with the
  way their values come back. One that read every record did not stop: it is
  listed apart, under **Maskings that ended with something left**, with the date
  it ended, and its **Resume** takes up what the org refused, or the field
  history and the posts the org would not let it read. One stopped, by you or
  by the org's daily API requests, while it deleted the field history of what
  it had masked did stop, though every record is masked: its **Resume** deletes
  the rest, and masks nothing again. What one
  killed before 1.96.0 left is counted in the org after the list is drawn, over
  the person accounts alone where it masks them alone, and not at all where its
  filter or its rules no longer say which records those are. A list that could
  not be read says so, on the tab and on Home, with **Retry**. One that can
  no longer be resumed -- its template's rules changed, its template was
  deleted, nothing kept of it says where it stopped, the backup its resume
  reads is no longer kept -- says why, and offers **Abandon** alone. One that another window or command line of this machine
  masks now is listed apart, under **Maskings still going on**, with neither:
  it is waited for, or stopped there, and refused to whoever resumes it or
  gives it up meanwhile. Home shows them
  for every org. On the command line, the end of a run, its dry run, a
  `--resume` that finds nothing and `verify` list them, each with the line that
  masks the rest and the line that gives it up (`waiting` in `--json`), apart
  those that read every record (`wentToEnd`), and apart
  those that go on in another process (`goesOn`), with no line; the plan
  of an environment names those of its mask resource's store, and the MCP
  server's `dataops_verify` gives them without the text of their filter
- **`--resume` takes the one its line names**: the same template, object and
  `--where` as the run that stopped. It says which others wait
- **When a run ends another.** A run of the same template with no filter, that
  masked every record of the same objects by the same rules, masked what the
  stopped one had left: it gives that one up, and says so (`covered` in
  `--json`). It never ends a masking in slices, nor one whose rules differ. One
  asked to delete the field history of what it masks (`--purge-history`) ends
  with a run that deleted it too, once none is left to delete of the records it
  had masked. A run held to a filter ends its own alone
- **What an earlier version kept.** Before 1.96.0, one stopping point was kept
  for each org and template, without its filter. It is read as it is, listed,
  and resumed by the line of the run that stopped; where its filter is not
  known, the list says so, and the command line that ran it resumes it with the
  same `--where`. A window or a command line still in an earlier version does
  not see the maskings 1.96.0 keeps, and removes none of them; nor does a
  restore it runs tell them of the records it puts back, which their resume then
  leaves as they are: update both before you restore

#### Told of what comes back

A masking left stopped is told of the records other acts put back, before each
is written: a restore of another backup, a rewind and its undo, the removal of
a Sync run, the undo of an emptying. One in slices masks them again once
resumed; one of whole objects that had handled them starts over. The act says
which. Of a masking in slices held to a filter, it counts apart those past its
last slice, such as a record made again: the resume reads them with the run's
filter, and masks those it still chooses. A masking that did nothing since the values put back were read had left
them as they are, and is not told.

The removal of a Sync run and the undo of an emptying say it before they write
too: in the question that opens before each, and on the command line in
`sync --remove <run> --preview`, in `empty --undo <run> --dry-run`, and before
the first write of either. They say per object how many records come back
unmasked that a masking had gone past, those that come back with the record they
hang from included, as contacts with their account or the task of an email with
the email, and what becomes of the
masking: one of whole objects forgotten, to be run again, or one in slices
that takes them again once resumed. The count is the most there can be: the
org may refuse some, or its bin hold them no more. With no masking left
stopped, nothing is read for it and nothing is said. Under `--json`, it is
`maskings` of the preview.

- **Each side tells its own.** The page and the pipelines it runs tell the
  maskings of this editor. `sandforge checkpoint`, `sync --remove`, `empty
  --undo` and `sandforge pipeline run` tell those of `sandforge dataops` in its
  own store, and a restore those of its `--store`. A masking run with another
  `--store` is told once its folder is named, with `--masking-store <dir>`,
  repeated for several; each act says the one folder it reads when none is, and
  names every one under `maskingStores` with `--json`. A masking of the editor
  is not told by a command. Give up a masking the act did not tell, where it
  was run, then run it again: its resume would leave these records unmasked
- **One that cannot be told holds the records back.** While the system will
  not open the journal of a masking of whole objects left stopped, or where
  that masking stopped cannot be kept, no record its rules may mask is put
  back: its resume could read past it and leave it unmasked. A restore of
  DataOps ends there; the other acts count those records as refused, with why,
  and go on with the rest. The message names the file. Close what holds it,
  give yourself the right to read it, or free room on the disk, then run the
  act again. Deleting the file forgets the records too: the masking's resume
  then starts from the last place the rest of what this machine holds proves,
  or masks every record again. So does giving that masking up, with **Abandon**
  on the Masking tab, or on the command line that ran it with `--abandon`: no
  resume carries it on then
- **Brought back with its parent.** A record the recycle bin gives back
  because the record it hangs from came back is told by a rewind and by its
  undo. A restore of a backup, the removal of a Sync run and the undo of an
  emptying look for them before they bring anything back: they read, in the
  recycle bin, the records of the objects the masking went through and those
  above them, deleted since the backup was read or the run began. So the
  restore of a backup of accounts alone tells it of their contacts, which the
  backup does not hold. A read the org refuses is said with its reason: the
  masking was not told of the records that came back unseen. Give it up if it
  is in slices, then run it again rather than resume it

#### In slices from the command line

`sandforge dataops anonymize --slices` masks in slices of `--max-records`
records, 50,000 unless given, from 100 to 1,000,000, and
`sandforge backup --slices` backs up in slices of that many:

```sh
npx sandforge dataops anonymize --org <alias> --object Contact --template tpl-ccpa-california --slices --dry-run
npx sandforge dataops anonymize --org <alias> --object Contact --template tpl-ccpa-california --slices --max-requests 200000 --yes
npx sandforge dataops anonymize --org <alias> --object Contact --template tpl-ccpa-california --resume --yes
npx sandforge dataops anonymize --org <alias> --object Contact --template tpl-ccpa-california --abandon
npx sandforge dataops anonymize --org <alias> --abandon <set>
npx sandforge dataops anonymize --org <alias> --restore <set> --slice 2 --yes
npx sandforge backup --org <alias> --object Contact --where "Contact:CreatedDate >= 2025-01-01T00:00:00Z" --slices
```

- **Without `--slices`**, a run whose object holds more than `--max-records`
  is refused before Production Guard is asked, exit `1`, and names
  `--slices` with the slices it would take; its dry run says so, exit `1`
- **`--dry-run` with `--slices`** says each object's slices, then the run's
  requests against what the org has left today -- it fits, it comes near, or
  about how many slices go today, the rest left to `--resume` --, no Bulk API
  batch, the disk in the store with what is free there, and the time. The
  requests are those of the whole line, its connection and its reads among
  them, and it says the least `--max-requests` takes, and about how many more
  a `--verify` does (`plan.verify` under `--json`). They are about as many: of
  a masking by the recognized personal fields, a relation that ties people to
  the records, the contacts of an account or the members of a campaign, counts
  for one request for 200 records, and past 2,000 of them reading them takes
  more, which `--max-requests` holds all the same. Of a run of whole objects,
  `--dry-run --json` gives both under `wholeRun`, `requests` and `verify`. What a
  run would be refused for -- more than 2,000 slices, the disk, a set left
  open, a `--max-requests` below that least -- ends it on exit `1`
- **`--max-requests <n>`**, with `--slices`, holds every request the line
  sends the org, from its connection on, and stops the run between two
  slices before the next would send more, exit `3`; 95% of the org's daily
  API requests stops it the same way. What the next may send counts the reads
  of whom its texts are about; the counts of the records created during the
  run stop at the bound too, and `--resume` makes them. A bound that does not
  reach the end of the first slice is refused before anything is written,
  `MAX_REQUESTS_TOO_LOW`, exit `1`, with the number that does. Only a mute
  given back, and a read, an update or a delete sent again after the
  connection dropped or the org answered it was busy, with the reads that
  look at the records of an update or a delete, may pass it. On
  a resume, it is given with `--slices` again. `--verify` is held to what the
  run left of it: the run says before it masks when the bound may not hold
  both; a verification not made, or stopped part way, ends on exit `1`, with
  the line that makes it. A run whose slices went
  through every record it counted, and that stopped before its last check, of
  the records created while it went, says that check alone is left, and in
  about how many requests `--resume` makes it: exit `3`, with
  `slices.lastCheckLeft` under `--json`. A bound that cuts the check itself
  ends the same way. The number is enough whether or not the records were
  created just before the masking. That resume first sends again the records
  the org refused, and deletes the field history and the posts the run had not
  reached: the number counts them all. A run that something else than its requests stopped between two slices says what under `slices.stoppedFor`,
  its code and its sentence: a disk with no room for the next slice
  (`SLICE_DISK_SHORT`), a slice the org would not read in time
  (`SLICE_READ_TOO_HEAVY`), one that could not be backed up
  (`SNAPSHOT_NOT_TAKEN`), or an object that grew past the 2,000 slices a set
  holds (`SLICES_EXCEEDED`). Full, that set would stop `--resume` at the same
  place: give it up with `--abandon`, then mask again with a higher
  `--max-records`. So does a slice the org would not read twice over: give the
  run up too, then mask again with a lower `--max-records` or a narrower
  `--where`
- **`--resume`** carries on the set of the template left open, with the same
  object and filter, `--slices` or not: in this process or another, on the
  same store, with the key the store keeps in `keys/`, one file per set that
  only its owner reads, deleted once the set is done, given up or deleted. It
  is refused before it writes anything once a slice it has left to write, or
  holds a record the org refused, lost its backup file or kept a part of it,
  `SNAPSHOT_DAMAGED`, exit `1`, and once that key is no longer there,
  `SLICE_KEY_LOST`, exit `1`; its dry run says so, under `wouldBeRefused`:
  `--abandon`, then the same line without `--resume`, masks every record again
- **`--abandon`** gives the set up, after a question unless `--yes`, and
  writes nothing to the org. It takes the set the template or the rules file
  left open, whatever the rules are now, or the set or the run it names,
  `--abandon <id>`, alone. It gives up a run of whole objects that stopped
  short too, its journal with it, one that does not read or that the system
  will not open included: the one of the `--object` and `--where` given, or,
  with neither, the only one of the template. With several and neither given,
  none is given up: exit `1`, `SEVERAL_MASKINGS_STOPPED`, each listed with its
  id. When none stopped, exit `1`, `NOTHING_TO_ABANDON`, the other maskings of
  the org that wait listed under it. An id the store kept once is said with
  when it went and why: a `--resume` withdrew it, the snapshot it reads back
  being gone, a later run masked what it had left, or it was given up. While another process still writes that run, or when
  the system keeps the journal, nothing is given up: exit `1`, naming the run
  or the file. The records it left keep their values until a run masks them,
  but for those of a write it was killed or cut off during: giving a masking up
  does not stop the org, which may still run that write for ten minutes at
  most. The question, and the message, say how many records it was sent and
  until when the org may mask them; a restore of the run's backup, asked from
  then on, puts their values back, and one asked before is refused
  (`RESTORE_CALL_UNDERWAY`). Past that time, they say that the org may have
  masked them. `--json` gives them as `unanswered`: `records`, `until` while the
  write may still run, and `inBackup` when a backup kept here holds their values
- **A `--rules` file edited while its set is open** stops the next run, exit
  `1`, and its dry run too: nothing is masked, no second template is saved.
  Give the file its first rules back and end the set with `--resume`, or give
  it up with `--abandon <set>`, then run the same line again
- **`--restore <set>`** puts back every slice not put back yet, the object
  masked last first, and the same line after a stop puts back the rest; `--slice <k[,k]>`
  those slices alone, again if they were; `--rewrite-all` every slice again.
  `sandforge backup --restore` takes a set the same way
- **`sandforge backup --where <Object>:<clause>`**, with `--object`, holds an
  object to a SOQL condition, read up to the first colon, one per object. The
  snapshot holds the records under it, not the object, and its listing says
  the filter; a masking run's check counts it only for a run under that same
  filter. `--list` names a set on one line, whatever its slices, with when the
  retention deletes it; `--delete <set>` deletes it whole, its key with it,
  and refuses a slice alone, and the set of a masking left open without
  `--accept-waiting-masking`
- **Exit codes**: `0` every record masked, `1` refused before anything was
  written, `3` partial -- slices not reached, `--max-requests` or the org's
  day, records refused or created during the run, or the count of the latter
  refused by the org --, `130`, `143` or `129`
  stopped by a signal, the set left open for `--resume`. A backup in slices
  stopped short ends on `3`, its set holding part of its objects

#### Where slices are not

- **A pipeline's Anonymize step masks no slices**: an object past what one
  backup holds refuses it before its first write, naming the panel and
  `--slices`, and a run of its template in slices left open refuses it too.
  A pipeline's Backup step backs up no slices either: past the cap, it keeps
  the records up to it, as before
- **`sandforge.yaml`** masks in slices with `slices: true`, `maxRecords` and
  `maxRequests` on a mask resource ([A mask
  resource](../environments.md#a-mask-resource)). Its apply never resumes or
  gives up a set left open: the plan blocks the resource until
  `sandforge dataops anonymize --resume`, or `--abandon`, run on the
  resource's store with its object and rules, ends the set

### Field history

A field whose history the org tracks keeps each change of it in the object's
history (`ContactHistory`, `LeadHistory`, `CaseHistory`,
`OpportunityFieldHistory`, `<Object>__History`), one line per record and
field, its old value and its new one. A masking writes over the fields it
masks, so each record it masks adds a line per tracked field, the original
value in it: on a scratch org whose contacts tracked Email and Phone, a
masking left every address and number it had just written over in
`ContactHistory`, as the org had held them. A sandbox copied from production holds the
history production had, those values among it, before any masking.

- **Said before it writes.** For each object a run writes whose history
  tracks a field it writes, the template's card on the **Masking** tab and the
  confirmation of Apply name those fields, the lines that already hold their
  values for the records the run is for, and that the run adds one per record
  and field it changes. The history object is found by the object's describe
  (its child relationship `Histories`); which fields it tracks is read from
  `FieldDefinition` on the object written -- on Account for the fields of a
  person account, whose changes Contact's history does not keep. An object
  whose history tracks none of the fields written is not named. A run held to
  a filter counts the lines of its first 2,000 records and says "at least"
  past them. A read the org refuses -- `FieldDefinition` without View Setup --
  is said in one line, and stops nothing. `anonymize --dry-run`, the line
  before the command line's question and an environment's plan say it too
- **A long text tracked without its value.** The org tracks a long text area
  (a text area of more than 255 characters) and a rich text area without
  their value: on a scratch org whose cases track Description, a masking of
  it wrote a line with `DataType` `StringPlusClob` and no old value nor new,
  a rich text `HtmlStringPlusClob` the same. Such a field, read as such from
  the object's describe, is said **tracked without its value**: its lines are
  not counted among those that hold one, are not deleted -- they hold nothing
  to mask, and the delete would only take away that a change was made --, and
  ask for no permission: an object whose only tracked fields are such fields
  offers no box and refuses no `--purge-history`. A verification of a masking
  counts none of them among what the history still holds
- **Deleted, when asked.** Where the user may delete those lines, the
  confirmation offers **Then delete the field history of what this run masks
  (cannot be undone)**, unticked; the command line takes `--purge-history`,
  and a mask resource `purgeHistory: true`. After each page it writes -- each
  slice's, in slices -- the run reads the lines of the fields it masks for the
  records it masked, two hundred records at a time, and deletes them two
  hundred a call. The lines that only say a record was created hold no value
  and stay. Deleted lines do not go to the recycle bin: nothing brings them
  back. A pipeline's Anonymize step set to `purgeHistory` deletes them the same
  way, and is refused, nothing masked, where the user may not. The same choice
  deletes the posts Salesforce made of those changes (see
  [The feed of the records](#the-feed-of-the-records))
- **Two gestures in Setup.** Deleting a line of field history takes the org's
  preference **Enable Delete from Field History** (Setup, User Interface) and
  the permission **Delete From Field History** in a permission set the user
  holds. Without either, the box is not offered and the confirmation names
  both; `--purge-history` and `purgeHistory: true` are refused before anything
  is written (`HISTORY_NOT_DELETABLE`, exit `1`), and the plan blocks the
  resource
- **What it says after.** The run's result, its `--json` answer (`history`),
  the audit trail and the output channel say, per history object, the lines
  deleted, those the org refused, and those left holding a value of a masked
  field for the masked records, counted again after the delete. The feed's
  posts are said beside them, `feed: true` on their entry. Where the org would
  not read the lines or the posts of some records, a query that times out for
  one, whether those still hold a value is said not known, for how many
  (`notRead`), never that none is left; `left` counts the others, and is absent
  when none was read. Where it was the run that stopped before it counted them,
  the entry says so instead (`stopped: true`) and gives no refusal of the org
- **Stopped, resumed.** A cancel or the org's day stops the deletes with the
  run: the records it masked whose lines it had not reached are kept with its
  checkpoint, and the result says how many. So are those whose lines or posts
  the org would not read, asked again once as the run ends. Either way the run
  ends partial, exit `3`, though every record is masked, and a resume of it
  deletes them first, masks none of them again, and deletes as it goes,
  whatever its own box. The checkpoint keeps 10,000 records an object: past
  them, the end of the run says that a resume leaves the others, and a
  [verification](#verifying-a-masking) what those hold
- **A restore writes the values back** to the fields, and the history keeps
  that too: a line per field it puts back, the masked value old and the
  original new
- **Erasing a person in place** does the same for the fields it overwrites on
  the person's records: its review says what the history keeps, and its
  confirmation offers the same box (see [Personal data](#personal-data-gdprccpa))
- **Out of reach.** What else keeps a value from before a masking, that
  neither the masking nor its verification reads. The end of a run says it of
  the names it masked, of the activities, of Field Audit Trail and of the
  objects whose feed the org does not follow now; each of these can be read and
  deleted, by hand:
  - **The records that point at a masked one.** A lookup that changes leaves
    the name of both records it pointed at in the history of its own record,
    and in the post of its feed: the case whose contact changed keeps both
    contacts' names, in two lines of `CaseHistory` whose `Field` is
    `Contact`, one with the two Ids, one with the two names. Masking the
    contact changes neither. Neither `OldValue` nor `NewValue` can be filtered
    on: read the lines of the lookup
    (`SELECT Id, OldValue, NewValue FROM CaseHistory WHERE Field IN
    ('Contact', 'ContactId')`), then delete those that hold a name (`DELETE /sobjects/CaseHistory/<Id>`,
    with the two gestures above). A post is read with its changes
    (`SELECT Id, (SELECT FieldName, OldValue, NewValue FROM FeedTrackedChanges)
    FROM CaseFeed WHERE Type = 'TrackedChange'`) and deleted by its `Id`
    (`DELETE /sobjects/FeedItem/<Id>`). The erasure of a person does both for
    the person it erases (see [Personal data](#personal-data-gdprccpa))
  - **The history of activities** (`ActivityFieldHistory`), where Setup tracks
    fields of the tasks and events: the value before a masking of a followed
    field stays in it. A user with View All Data reads it, by `ActivityId`, a
    few activities at a time; Salesforce's reference lists `delete()` among
    its calls, and did not in earlier versions of the API
  - **Field Audit Trail** (`FieldHistoryArchive`), an option of Salesforce:
    the lines its policy moved there from the field history. A user with
    Retain Field History reads it, by `FieldHistoryType`, `ParentId` and
    `CreatedDate` in that order; deleting takes the permission **Delete From
    Field History Archive**, turned on in Setup, User Interface, then
    `delete()` by Id or `deleteByExample()` of the SOAP API, or
    `Database.deleteImmediate()` in Apex. Deleting the record leaves them there
  - **A feed no longer followed.** Once an object's feed tracking is turned off
    in Setup, its records get no post any more, and those made before may
    still be there. A run and a verification look for the posts of the objects
    the org follows today, and name the masked objects it does not
    (`feedsNotFollowed` in `--json` and in the attestation), whether it ever
    followed them or not: the org does not say. The verdict of a verification
    is of what it read, and does not count them. To count those posts, turn
    the object's feed tracking on in Setup, then verify the masking; to delete
    them, mask with `--purge-history`; then turn it off again

### The feed of the records

Where an object's feed tracking is on -- it is for the name of an account and
of a contact in an org as Salesforce delivers it -- a change of a followed
field makes a post in the feed of the record, "Contact.FirstName: Jane →
Peyton", read by whoever opens it. A masking treats these posts as it treats
the field history, with the same choice.

- **A masking asks for none.** The updates of an object the org follows ask
  Salesforce for no post, which its SOAP API alone allows
  (`DisableFeedTrackingHeader`): those updates go through it, as many records
  a call as through REST. A text a **Redact** rule rewrites goes apart, one
  call more for up to two hundred records: it is written only where the
  record has not changed since it was read, which REST alone can ask, and the
  post it makes says that a text changed, not its value, where the text is
  longer than 255 characters. The rest is written after it, with no post. Where
  the org then refuses the rest, by a validation rule on another field for
  one, or gives no answer to it, the run says how many of the records it left
  have their text redacted already, and names them (`textsAlone` under each
  object in `--json`); a resume writes the rest
- **When a post is made all the same**: an org that refuses its SOAP API to
  the session, a value that XML cannot carry -- a control character --, or
  that is not of the type of its field, whose record alone goes through REST,
  and a followed text of 255 characters or fewer that a Redact rule rewrites.
  A refusal of the moment, the server unavailable, is waited for: the same
  call goes again, up to three times, then through REST, and the next one asks
  for no post again. Where that made posts that say a value -- the run reads
  the feed of the first records written so, Salesforce saying nowhere which
  fields it follows --, its log says how many records of an object went
  through REST, which fields the posts say, and why, without a value; where
  the org follows none of the fields sent, it says nothing. The end of the run
  says how many of the posts left it made itself, and why (`made` and
  `madeBecause` under `history` in `--json`), apart from those that say a
  change it did not make
- **Posts from before.** A name changed last year is in a post too. For each
  object it writes, the run says before it begins the followed fields, the
  posts that already hold their values for its records -- at least so many,
  past 2,000 posts read --, those people commented on, and those that also say
  the change of a field it does not write
- **Deleted with the field history.** The same box, `--purge-history` or
  `purgeHistory: true` deletes the posts of the masked records that say a
  change of a masked field. A post that says the change of a field left as it
  is as well goes whole: Salesforce deletes no change on its own. A post a
  person wrote is never read nor deleted, nor its comments, nor its files
- **Posts with comments stay** unless asked for: they hold what people wrote.
  A second box, **Delete the posts people commented on as well, with their
  comments (cannot be undone)**, `--purge-commented-posts` beside
  `--purge-history`, or `purgeCommentedPosts: true` beside
  `purgeHistory: true`, deletes them with their comments. Without it, the run
  says how many it kept, and they still say the value; with it, one that is
  left is one the org refused to delete, and is said so
- **Who may delete them.** A user deletes a post made under their own name;
  one made by someone else takes **Modify All Data** or **Moderate Chatter**.
  Salesforce says it post by post, as they are deleted: those it refuses are
  counted, with that permission named. A user who has no access to Chatter
  deletes none: where the feed already holds a post of what the run writes, the
  box is not offered, and `--purge-history` is refused before anything is
  written (`HISTORY_NOT_DELETABLE`), by its dry run as well. Where it holds
  none, the run goes, deletes the field history, and says the posts it made
  all the same, if any (`notDeletable` on their entry)
- **Left, and said.** A run that deletes none counts at its end the posts left
  that hold a value of a masked field, over its first 2,000 masked records,
  those it made itself apart, and a verification counts them all
- **Nothing brings a post back.** A deleted post does not go to the recycle
  bin, and no backup keeps it: restoring the masking gives the values back to
  the fields, not to the feed. A restore of an object the org follows makes a
  post of its own, "Peyton → Jane", which says a value that is the record's
  again
- **What else writes over a value.** A Sync that anonymizes and a clone that
  anonymizes with `--upsert` ask for no post either, and say at their end what
  the history and the feed still hold ([Sync](sync.md#what-a-run-writes),
  [Forge](../forge-reference.md#what-forge-handles-for-you)); the erasure of a
  person in place does as a masking does; a rewind over a masked org makes the
  posts of an ordinary update, and says so before it writes
  ([Checkpoint](checkpoint.md#the-preview)). An Autopilot copy and a frozen
  dataset write over no record that was there before them

### Verifying a masking

A masking says what it wrote and what the org refused; **Verify the masking**
looks afterwards at what the org holds. It reads again, by Id, the records
whose values the run kept before it wrote -- the backup **Keep the values
first** takes, or the slices of a run in slices -- and compares them with
those values. It writes nothing.

- **Where.** On **Masking**, in the result of a run, beside the backup it
  took; on **Backups**, on the backup of a masking run and on the set of a run
  in slices. A backup taken by hand, a Sync run's, a checkpoint's or a backup
  in slices holds every field of its records, and nothing says which a
  masking wrote: it offers no verification, and asked from the command line
  it is refused, `MASKING_NOT_VERIFIABLE`. A run that kept no values cannot
  be verified: its result says so, and how to keep them on the next run. The
  result of its resume says the same, as the resume of a run that kept them
  is verified against the backup of that run. The run says which it is, in
  `valuesKeptIn` of its answer -- the backup or the set to verify, or null
- **Values left.** For each masked field, a record that still holds the
  value kept, not empty, is a value left, counted per object and per field.
  A value its rule writes as it was is counted apart, never as left: a
  constant that was the value already, a truncation of a value no longer than
  what it keeps, a dash under Shuffle, text a redaction found nothing to
  replace in. A sandbox masked before holds names drawn from the
  same hundred first names and hundred last names, and companies and cities
  from the same lists of ten: since 1.96.0 a Fake rule draws again one the
  record already holds, so no record keeps it. Of a masking run by an earlier
  version, about one record in a hundred holds the first name, or the last
  name, it already held, one in ten its company or its city, and counts as a
  value left: open the records it names, a made-up name on both sides is the
  draw's, not a person's
- **Found elsewhere.** In every text field of the record -- text, long and
  rich text, email, phone, URL, not only the masked fields -- an email
  address kept from a masked field, a phone number by its last 8 digits, as
  the search for a person compares one, or the full name, first name and last
  name kept, as a whole word. An address and a phone number are
  looked for in the record they were masked on, not in the others, and an
  address at `example.invalid`, one a masking wrote before, is not looked
  for. A full name is looked for in every record the verification reads, of
  every object: that of each person the masking anonymized -- a first and a
  last name it masked on one record, or a name whole it masked (the name a
  web form supplied, the name an email was sent from, an assistant's) --,
  read from the values it kept, on this machine. Of a masking by the
  recognized personal fields (automatic), since 1.96.0, the verification also
  looks for the people its records point at and it did not mask, the contact
  of a case masked without the contacts, the user who owns it, in every text
  field someone writes, the ones no rule of the masking names among them: a
  name in one of those is counted, whenever it came there, and one typed since
  in a text the masking wrote is not. It reads their names in the org, in requests
  counted with its others, and ends incomplete, saying how many and of which
  object, where the org does not give some. It looks as well, since 1.96.0, for
  the company each record is tied to, in the texts a Redact rule wrote alone, as
  the masking reads them: that of an account the masking masked, by the name it
  kept, under any template, that of an account it left, read in the org, under
  the automatic one, and the one a lead named itself (`as: "company"`). It
  holds the names of 200,000 accounts: where a record is tied to one past
  them, it ends incomplete and says how many (`PAST_THE_NAMES_HELD`), whose
  texts are yours to read. It finds an address, a number and a
  name in the other forms that masking reads too, escaped in a link, encoded,
  cut in two, run together or over the tags of a rich text, the name of a
  company among them ([Redact](#masking) lists them): one that said no
  value left before 1.96.0 may count some, exit 1. Of a masking by any other
  template, it reads nobody more. Since 1.96.0 a full name is found as a copy
  that anonymizes everything finds one: in either order, "MARTINEZ Jeanne", with or without its accents, a
  hyphen or a space between the words of a compound name, "Jean Pierre Roy"
  for Jean-Pierre Roy; past 200,000 people, in its own order and spelling
  alone. In a text the masking wrote, half of a full name it held is found too,
  since 1.96.0: the first name left in front of a made-up last one, "Bonjour
  Rémi Martinez" for Rémi Roy, or the last name behind a made-up first one. It
  is a name left, exit 1, but where its word is also one a masking draws,
  which is listed to read again. So is the half a link holds, the name of a
  file, a login or a word with nothing between the two, `/in/remi-Martinez`,
  `CV_Remi_Martinez.pdf`, `RemiMartinez`. A first or a last name alone
  is looked for in the records of its
  person and in those that point at them, "Rémi called" or "Roy called" on Rémi
  Roy's record or on his case, and on a case that holds his name as its web name,
  by the rule of the short texts above, "Dean of
  Students" being no Dean's; the lookups are read with the record. In any other
  record it is not looked for, but for a last name after a title, "M. Roy":
  too many hold one that is nobody's. A record is counted once per field. A
  sandbox masked before holds made-up names, and the next masking gives one
  record the name another held: a name equal to the one the record now holds,
  its first and last name as read back, is not counted, nor is the one the
  person it points at now holds, the contact of a case, nor, in a field the
  masking wrote whose text did not name them before, one it gave anyone. A
  text that named them before is counted, whoever holds that name now, and so
  is one in a field the masking did not write. The people's own objects are
  read first for it. Nor is a field nobody writes read for one, a contact's `Name`, which the
  org composes of its first and last name. A generic contact's name --
  "Customer Service" -- found in another record's title is counted: the
  verdict says left, and the field and the count say where, for you to
  judge. What it does not find: the name of someone no record of the masking
  points at; under any template but the automatic one, that of anyone the
  masking did not anonymize; and, under every template, the real name of
  someone an earlier run masked. Their record holds a made-up name by then,
  and the masking of the records that point at them, run after, has no real
  one to look for in their texts, nor has its verification, which may say no
  value left: mask the people and the records that point at them in one run,
  or restore the backup of the run that masked the people, then mask both
  together. So it is of the accounts, and of the companies the texts name
- **To read again.** The words that may be a name of someone the masking
  anonymized and that the masking leaves, because a sentence says them as well:
  "please mark stone as delivered" where a contact is named Mark Stone, "la luz
  roja" for Luz Roja, and, on the person's own record, "Livraison à Nancy" for
  Nancy, "the june file" for June or "Long wait" for Tom Long. After a masking under the
  automatic template, since 1.96.0, so are the two names of someone the record is
  not about each in its cell or on its line, joined to other words or shared by
  two people ([the whole list](#the-names-read-in-a-text)). So is his last
  name alone in a link, a company's as often: "www.roy-plumbing.example" on Rémi
  Roy's case. His full name in a link, the address of his profile, is a value
  left, but in a text a Redact rule of a template you wrote masked: it leaves
  links as they were, and the text is listed to read again. So is a last
  name alone that the masking wrote for someone else as well, in an org masked
  before. A text masked before 1.96.0 may hold more of
  them, "the hope file" on Hope's own task. Words the sentence plainly says,
  "she will call" for Will, are not listed. Each field is
  listed with how many records and the Ids of the first fifty, never the words
  themselves, and `--json` gives it under `toReadAgain`, `as: "words"`. The
  verdict and the exit code do not count it. Open the records: where the words
  are a person's name, change them by hand in the org.
  Listed too, since 1.96.0, after a masking under the automatic template: a text
  it redacted that holds a number of someone, a phone, a social security, an
  identity, a card or a bank account number, by the reading that replaces them
  ([Redact](#masking)). No other field of the record holds it now: it was typed
  since the run, or left there by a version that did not read it, or is a code
  that reads as one. `as: "number"` in `--json`. A phone the record held before
  the run is a value left
- **Field history and feed.** For each object, the lines of its field history
  that still hold a value of a masked field for the records read back, counted
  200 records a request, as [Field history](#field-history) counts them: a
  masking writes the value it masks into the history of a tracked field, as
  its old value, unless it deleted them. Then the posts Salesforce made of a
  change of those fields in the feed of the same records, read as
  [The feed of the records](#the-feed-of-the-records) says, with those people
  commented on among them. Each line and each post is a value left
  (`historyLeft` and `feedLeft` in `--json`), the posts made before the run
  among them, and the verdict names the run that deletes them. An object that keeps
  no field history says so; a count the org refuses, or the bound of requests
  reached first, is named, and the verification is then incomplete. The
  history and the feed of other records, that of activities and Field Audit
  Trail are not read ([Out of reach](#field-history))
- **The records tied to them.** A masking masks the objects it names. The
  tasks and the events with the people masked or about the records masked,
  their cases, and the emails of those, exchanged with them or about them, keep
  what they hold unless the run masks those objects too. Since 1.96.0 the verification reads them, looks
  in their text fields for the addresses, the numbers and the names the
  masking took away -- a name as above: whole, alone in the task or the case of
  its person, after a title in any -- and says object by object how many records
  still hold one,
  and in which field, never the value. An email's people are read from its
  relations (`RelationAddress`) as well. Words that may be a name are listed to
  read again there too. What it did not read to the end -- past the bound of
  requests, or an object the org refuses to show -- is named, with the code,
  but for the emails of an org that has none. So are the tasks when the org
  shares activities and refuses whom else they name (`TaskRelation`), and the
  emails when the relations, the cases or the tasks they are found by were not
  all read. It is under `tied` in `--json` and in the attestation, and changes neither the
  verdict nor the exit code: these say whether the masking did what it was
  asked, and it was not asked for those records. A read of them the org did not
  answer, the connection lost for a moment, leaves the verification
  incomplete: verify again once it answers. The sentence of the verdict
  says both: no value left in the records masked, then what the others hold.
  [What a masking leaves in the records tied to
  it](#what-a-masking-leaves-in-the-records-tied-to-it) says what takes it away
- **Counted apart, never as verified**: the records the org no longer gives
  back by Id, deleted since or out of the user's sight; the records not read,
  past the bound or because the org refused the read, which is named by its
  code, or that the backup's file no longer gives back (`SNAPSHOT_DAMAGED`);
  the masked fields the org no longer shows the user, or shows masked, an
  encrypted field read without View Encrypted Data; the encrypted fields no
  rule names that the org shows masked and that hold a value on a record read,
  where none could be looked for (`textsNotRead`), which leave the verification
  incomplete, a clone's too -- one empty on every record is not named; of a set, the slices
  restored since, whose values are back on purpose, the slices never backed up,
  and the records created during the run that no slice kept; of a set stopped
  before its end, open or given up, per object, the records no slice reached
  (`slices.notReached`), without a number when the run held none, as a set kept
  before 1.95.0; and the objects whose records created during the run were not
  counted (`slices.lateNotCounted`); of a snapshot, per
  object, the records its run left as they were because it holds no copy of
  them (`notKept`): this run did not mask them, and another does. Verify the
  backup of that other run then, as this one stays incomplete; and, of a
  snapshot too, that its run did not say every one of those (`leftUnsaid`): it
  was stopped before its end, could not look for the records created while it
  went, or could not update the snapshot. Resumed to its end, the run says them;
  or a new run, verified with a snapshot of its own
- **The verdict**: no value left, every record kept read and no value looked
  for found in one; values left, in a
  field, elsewhere in the record, in the field history or in the feed; or
  incomplete,
  nothing found left but records, fields or the history not read, records no copy was
  kept of, a set of slices stopped before its end, or a run that did not say
  all it left. Every value compared still there says the run wrote nothing, or
  the backup was restored since. Whatever the verdict, a line beside it says
  what a verification cannot see: in a text, the name of someone the masking
  did not mask -- and, of the automatic template, that no record it masked
  points at --, and a first or a last name alone of someone the record is not
  about, "Roy called" on another customer's case, but for a last name after a
  title
- **Bounded, and said.** A verification sends at most 1,000 requests, or
  what a run given `--max-requests` left of them, those
  that connect to the org among them: a
  describe of each object, then a read of each 200 records, a few columns at a
  time on a wide object, as a restore reads them, then the records tied to
  them: a describe of each of their objects, and a read for each 200 records
  masked and each 200 emails. It says the requests it sent
  and how long it took; past the bound, the records left are counted not read,
  and `sandforge dataops verify --max-requests` reads further
- **What the page shows.** The counts, and for each value left or found
  elsewhere the Ids of its first 50 records, to mask again. Each Id opens its
  record in the org the verification read, in the browser: the page names the
  verification and the record, and the extension opens only a record that
  verification listed, from the org's own address over HTTPS. No value read
  from the org is shown, kept or logged. A verification goes in the audit
  trail (Reports), as a masking verification, with its counts and names
- **The attestation.** **Export attestation** saves it in Markdown or JSON:
  the org by its name and type, the template and each field with its method,
  what the masking anonymized by default (`anonymizationMode`: `everything`
  for the automatic template, `standard` for a template's own rules), the
  masking run, the backup and when it was kept, the counts per object and
  per field, the records of each object the run left unmasked among them, and
  the requests and time it took. In the mode `everything` it says what that
  replaced: the fields it names under Rules, those SandForge recognized as
  personal when the run began, with that date; a field it does not recognize
  is not among them, and keeps its value. Of a run a resume carried on, it
  names under Not masked (`recognizedSince`) the fields personal in the org
  since, which keep their values, or says that they are not known
  (`recognizedSinceUnread`). Beside its verdict it
  says what a verification cannot see (`cannotSee`). It holds no value and no
  record Id. Its Markdown quotes the SHA-256 of its JSON, which `sha256sum` of
  the JSON file gives back. Its `history` lists, per object, the history
  object and the lines left, or that the object keeps none, and the feed and
  the posts left (`feed: true`) where the org follows the object. The rules a set
  of slices was masked with are read from its template as it is now; deleted
  since, or the automatic one, whose rules no store holds, its fields are
  named without their method

From the command line:

```sh
npx sandforge dataops verify --org <alias> --backup <snapshot or set> --out attestation.md
npx sandforge dataops anonymize --org <alias> --object Contact --template tpl-gdpr-standard --verify --out attestation.json --yes
```

- **The maskings that wait.** After its verdict, `verify` lists the maskings of
  the org that stopped before their end (`waiting` in `--json`), those that read
  every record and left what the org refused, or would not let them read of the
  field history (`wentToEnd` there), then those
  another process still writes (`goesOn`): what they left, or have not
  masked yet, keeps its values, whatever the verdict on this one, unless another
  masking has gone over it since. They change neither the
  verdict nor the exit code ([Several maskings may wait](#several-maskings-may-wait))
- **`verify --backup <id>`** takes the snapshot a run printed, or its set of
  slices; `--out` writes the attestation, Markdown for a `.md` file, JSON for
  a `.json` one; `--max-requests <n>` sets the bound, 8 at least; `--json` prints the
  verification as the panel receives it, the Ids of what is left among it
- **`anonymize --verify`** verifies the run once it ended, against the
  snapshot it took or its set; a resume of a run of no slice, against the
  snapshot of the run it resumes -- the first run, when a resume stopped
  short in turn and was resumed again
- **Exit codes**: `0` no value left and every record read; `1` values left,
  records not read or not kept, or the verification refused. What records of
  other objects tied to those masked still hold is said, and changes none; that
  the org did not answer the read of them is `1`, to verify again. With
  `anonymize --verify`, the run's own code stands when it is not `0`
- **In a pipeline**, an Anonymize step set to `verify` verifies its masking
  once it ended, against the snapshot it took, and fails on a value left, a
  record not read or a refusal, its verdict in its result, by object and
  field in counts, without a record Id (see
  [Automation](automation.md#step-types))

### What this machine keeps of an org

A backup, a checkpoint, the backup **Keep the values first** takes, the
journal of a rewind: each holds records' values unencrypted on this machine,
and restoring one, rewinding to one, undoing that rewind or replaying one
into another org brings back what an erasure or a masking wrote over. A
rewind leaves the fields masked since as they are, and is refused for a
person erased since; an undo and a replay are refused for either, until you
accept it (see [Undo](checkpoint.md#undo) and
[Replay in another org](checkpoint.md#replay-in-another-org)).
They are kept in five places, which the page reads as one:

- the backups of the **Backups** tab, in the editor's storage;
- the snapshots of `sandforge dataops` and `sandforge backup`, in `backups/`
  of the folder `SANDFORGE_JOURNAL_DIR` names, `~/.sandforge` by default;
- the snapshots of an environment's mask resource, in
  `env/<Organization Id>/<environment>/dataops/<resource>/` of that folder,
  until the environment's destroy deletes them;
- the checkpoints, in its `checkpoints/`, the panel's and the command line's
  alike;
- the journals of their rewinds, in each checkpoint's `rewinds/`, until Undo
  can no longer bring anything back.

An org's copies are those taken under its entry in the list of orgs, its
alias or its username, and every other one of the Organization Id they were
taken of: the org under another alias, a sandbox under the alias it kept
through a refresh. The panel knows every Organization Id the org had -- its
own, and those its refreshes replaced, as the Checkpoints page lists its
checkpoints by --: a copy taken under its alias or username of another
Organization Id is another org's that had the name before, a scratch org
deleted say, and is left out. `sandforge dataops copies --org <alias>`
lists every copy under the alias. What is read is counts, dates, objects and
folders, never a value, from this machine alone: no org is asked. The records
of a copy are read to know whether it holds those erased, and what is found
stays on this machine. A folder that cannot be read is named, and its copies
are not counted.

- **After an erasure**, once anything was erased, the section lists by kind
  the copies this machine keeps that hold the records erased, and offers to
  delete the backups and the checkpoints among them, with the journals of
  their rewinds, after a question that names the org and says none can be
  restored, rewound to or undone any more. The copies that hold an object
  erased, or an object whose records the org deleted along with it, are read
  on this machine: one counts when it holds one of those records, by its Id,
  or the other half of a person account; a checkpoint also when the journal of
  one of its rewinds does. The org's other copies are counted as holding none
  of the records erased, and left as they are.
- **A copy that could not be read through** -- damaged, on another host, or
  still unread after twenty seconds -- is said apart, as it may hold the
  records too. So is one that holds the email address, the name or the phone
  number the person was searched by on a record of another Id: a namesake, or
  the person before their record was made again. Neither is deleted by the
  offer: the Backups tab, the Checkpoints page and `sandforge dataops copies`
  list them.
- **After a masking verified with no value left**, Verify the masking lists
  the copies of the objects masked taken up to the backup Keep the values
  first took, that backup among them, and offers the same; the copies that
  hold none of these objects are counted and left. It says to save the attestation first:
  once that backup is gone, the masking can no longer be verified again nor
  put back. A verification that finds a value left, or cannot say when the
  values were kept, offers nothing: the backup is what a masking run again,
  or a restore, reads. The result of a masking, its verification and this
  offer show on the org that was masked alone: under another org the page
  says which one a masking under way writes to, and nothing of what it left.
- **The snapshots of the command line and of an environment** are named and
  counted, and deleted from a terminal, which `sandforge dataops copies`
  gives the line for. The Backups tab asks for its list again once backups
  are deleted from either offer.
- **A copy whose records are not here** is not counted among them, nor in
  those **In this org** and `sandforge audit --left` count: it holds no value
  on this machine. A backup of the Backups tab whose records are on another
  host is said apart, and is not deleted by the offer: a window on that host
  deletes it with its records.

From the command line, without the editor and reaching no org:

```sh
npx sandforge dataops copies --org <alias|username|00D…> [--before 2026-11-20T10:00:00Z] [--json]
```

It names each copy with when it was taken, its records and objects, its
folder, and the line that deletes it: `sandforge backup --delete <id>` for a
snapshot, with `--store` when it is not in the default store, and no `--org`:
the id names the snapshot, of whatever alias it was taken under. One that a
masking which stopped reads to go on is refused there, with how that masking is
ended first. A snapshot
that lost records of an object, or a slice, says so above that line, as
`sandforge backup --list` does (`recordsGone`, `slicesGone`, `nothingLeft` with
`--json`); with none left, it holds no value and that line takes it off the
list. A checkpoint gets `sandforge checkpoint delete --org <alias> --checkpoint
<id>`, the journals of its rewinds with it. An environment's snapshot is deleted by
that environment's `sandforge env destroy`, or an apply once its resource is
gone from the file. `--org` given an Organization Id names the copies of that
org under any alias; `--before <instant>` keeps those taken up to it; `--store
<dir>` reads that store in place of the default one; `--json` gives them, each
with its `deleteLine`. The editor's own backups are not read from a terminal:
the Backups tab lists them. It writes and deletes nothing: exit `0`, or `3`
when a folder could not be read.

### Personal data (GDPR/CCPA)

Find which fields hold personal data, then handle a data subject request: find
one person's records, export them, and erase them.

**Personal data inventory.** Pick up to 10 objects and **Find personal data**:

- The fields are named by the detector the Seed and Sync pre-flight checks
  run, from their API names, labels and types (an `email` or `phone` type, a
  name like `Birthdate` or `MailingStreet`). It reads each word of an API
  name too, for a text field (and a date, for a birth date), in English,
  French, German, Spanish, Portuguese, Italian and Dutch: `Customer_SSN__c`,
  `Bank_Account_Number__c`, `Birth_Date__c`, `DOB__c`, `Given_Name__c`, `Prenom__c`,
  `Nom_de_famille__c`, `Vorname__c`, `Apellido__c`, `Achternaam__c`,
  `Cognome__c`, `Fecha_Nacimiento__c`, `Date_Naissance__c`, `NIR__c`, `DNI__c`,
  `CPF__c`, `Steuernummer__c` and `Codice_Fiscale__c` are named. So is what
  someone is, whatever the field's type, in those languages and in Japanese
  written in Latin letters: `Geschlecht__c`, `Nacionalidad__c`,
  `Estado_Civil__c`, `Religione__c`, `Discapacidad__c`, `Ketsuekigata__c`. A
  text that says the type, the country, the dates or the status of a paper,
  `Passport_Country__c` or `Tipo_Documento_Identidad__c`, is not; one that holds
  the number too, `Drivers_License_Number_and_State__c`, is.
  The words alone name no picklist (`Address_Type__c`). In a Sync, a field
  the target marks unique, which a write may match on, is not anonymized for
  its words, nor for a national number, a name or a birthdate in another
  language than English: the run writes it as read and names it. `Nom`,
  `Nome` and `Nombre` alone name nothing, `Nombre_Enfants__c` is a count, but
  beside the other half of a name on the same object: `Nom__c` is named with
  `Prenom__c`, `Nombre__c` with `Apellido__c`. So are `NIF__c`, a company's
  number as often, and `Genero__c`, `Raza__c` or `Behinderung__c`, a kind of
  music, a dog's breed or what blocks a site as often, beside a person's name
- A sample then confirms them: the **last 200 records of each object by Id**,
  the newest ones. For each field the inventory says how many sampled records
  fill it, so a field the detector names but nobody fills shows as empty in
  the sample
- The sample's text values are handed to the same detector, which names the
  fields whose values look like an email address, a phone number, a card or
  an account number, whatever they are called. That is a pattern match: a
  company registration number reads as a phone number to it, and the
  inventory says how many of the sampled values matched. An IBAN counts only
  when its country, its length and its check digits hold, a card number only
  when it passes the Luhn check: a product code or an id of the same shape in
  a case's subject is neither
- Of the emails it says that a rule on their fields masks the drafts alone, as
  Salesforce lets no one change an email sent or received
- What an erasure in place writes over for the words of an API name alone is
  listed too, whatever the sample holds: a text named for a phone number or an
  email address, `Tel__c` or `Telefono__c`, and a Number field that holds a
  person's number, `Mobile__c` or `NIR__c` ([which
  ones](../forge-reference.md#recognized-personal-fields))
- So are the checkboxes that say something of a person, a disability declared,
  which an erasure unticks: they count as filled where they are ticked. The
  other checkboxes and the lookups are left out (they hold a flag or a
  pointer, not a value), and so are the values the org writes itself, such as
  a photo URL
- **The org's own classification** is read too: how an admin classified each
  field in Setup, its **Compliance Categorization** and its **Data
  Sensitivity Level** (the Tooling API's `FieldDefinition`, one request for
  up to ten objects, counted on the page). A field it classifies is listed even when
  the detector does not name it (a custom field with a neutral name put in
  GDPR), found from "the org's classification", with its groups and level; a
  field both name says both. The class it takes: HIPAA gives PHI, PCI gives
  PCI, GDPR, CCPA, PII, COPPA and PersonalInfo give PII, and a group the org
  adds later gives PII too. A field in no group but with a sensitivity level
  is Confidential, unless the level is `Public` or `Internal`; an admin can
  rename the levels and add others, and a level SandForge does not know
  counts as sensitive. A person account's field of Account
  (`PersonEmail`, `<X>__pc`) takes the classification of the Contact field
  it stands for (`Email`, `<X>__c`): read live, Account's `FieldDefinition`
  lists those fields without it, and Contact is read for them, one request
  more
- A read of the classification the org refuses (the connected user lacks
  View Setup and Configuration, for instance) is said on the first line of the
  inventory, which goes on with the detector alone: for the objects it names,
  the list is not whole, a field that only the org classifies as personal not
  being in it. A template built from the inventory says it above its rules too
- A field the org classifies that the connected user cannot see — its
  field-level security gives them no read access, or the describe leaves it
  out — is named apart, with its groups: "classified by the org, hidden from
  you: not read, not overwritten". Nothing is read of it, so it is neither
  listed with the others nor overwritten by an erasure. Give the connected
  user Read and Edit access to the field (field-level security, in a
  permission set) and run the inventory again
- Only counts come back to the page: no value read leaves the extension
- **Build a masking template from these fields** opens the Masking tab's
  editor with a rule for each field found, the method proposed for its kind
  (see [Masking](#masking), _A template drawn from the org_); nothing is
  saved before its Save

**Data subject request.** Type the person's email address, name, phone
number, or several, and **Search**. It looks in the objects the inventory read:

- An address is looked for in the email fields, a number in the phone fields
  (and in a text field named like one, such as a case's Web Phone), and a name
  in the record's name field. A number is compared by its **last 8 digits**,
  however it was typed: `+33 1 23 45 67 89` and `01.23.45.67.89` are the same
  number, and so is one typed in Arabic, Persian, Devanagari or full-width
  digits, `٠١ ٢٣ ٤٥ ٦٧ ٨٩`. An address and a name are compared whatever their
  case
- Each object is **counted first** (`SELECT COUNT()`), and only an object that
  holds something is read, **at most 200 records per object**. When more
  match, the result says so, and only the records listed can be exported or
  erased
- Knowledge articles are looked in whatever their status, drafts and archived
  versions with the published ones
- Tasks and events are looked in with those Salesforce has archived, which a
  list and a report leave out: they are exported and erased with the others, and
  counted with what a delete deletes along
- The copies of an event Salesforce keeps in the calendars of the users it
  invites are listed too, as each holds what the event does. An erasure in
  place writes the event, then reads its copies again: one that still holds
  what was erased is counted as refused, with the way out (erase the event
  itself, or delete the copy). A delete takes a copy that went with its event
  as deleted
- Records are found by what they hold, not by what points at them: a case
  whose contact is the person is found by its own email and phone fields, not
  through the contact
- **Export** writes every field of every record found to a JSON file you pick.
  The records go straight from the org to the file: they never reach the page
- **Erase** acts on the records you leave ticked, one of two ways:
  - **Anonymize in place**: the DataOps anonymizer overwrites the fields that
    hold personal data — those the detector names on these very records, by
    name, by type, or by an email address or social security number in their
    values; a text its API name gives to a phone number or an email address,
    `Tel__c`, and a Number field that holds a person's number, `Mobile__c` or
    `NIR__c`, as the inventory lists them; since 1.96.0, the parts of an
    address down to its city, its country and its coordinates, in the
    [languages read](../mcp.md#what-a-clone-replaces-and-what-it-leaves); the checkboxes that say something of
    them, unticked; and those the org classifies as
    personal, as the inventory reads them — and the person's name (the name
    field where it can be written, an account's; else first, middle and last
    name). The review names the fields
    it overwrites because the org classifies them, with their groups, and
    says when the org refused that read: the fields overwritten are then those
    SandForge names itself. Since 1.96.0 the erasure then asks before it writes,
    the objects named with the org's answer: a field its admin alone classified
    would stay, and nothing would say which. Told no, it writes nothing, and the
    request log keeps it as stopped. Give the connected user View Setup and
    Configuration to have it overwritten. A field the org classifies that the connected user
    cannot see is named apart in the review, "not read, not overwritten",
    with the way to reach it (Read and Edit access to the field); the
    result counts it as left as it is, and the request log says how many
    such fields the erasure left. A made-up value where the
    anonymizer knows one (a name, an email, a phone, an address), nothing where
    the field may be empty. Since 1.96.0 a phone number takes one of the range
    kept for fiction, in the layout it has on each record, `06 39 98 XX XX` for
    `01 98 76 54 32`: one for the same number on two of the records, two for two,
    and in a text that holds it the same again, in the layout found there. A checkbox that says something of a person by its
    name, its label or the org's classification is unticked, and the review
    names it; one that says what the person chose, an opt-out, a refusal or a
    consent, is left as it is, and the review and the result name it too. A field that held nothing is left empty, and a
    field you may not edit is left as it is and named. A record the org
    refuses for the value of one field is sent again with that field emptied or
    made up another way, then without it: the rest is erased all the same, and
    the record is counted as refused, with its Id and the field. An email sent
    or received keeps what it holds, as Salesforce lets no one change one: the
    review says how many before anything is written, the drafts alone are sent,
    and the result counts the others, each with its Id, as not erased. Choose
    **Delete** for them. The company the
    person works for stays, on its account and in the texts that name it, the
    title of the person among them, "Director of Lumiere Fictive": the request is
    about the person, and the name of the company is in the records of its other
    contacts too. Where the two together still say who it was, the only director
    of a small company, clear the title by hand, or delete the record. Made-up names and
    addresses can look like another record's: the result says what the
    org's active duplicate rules wrote during it for the records it
    overwrote, kept, as a masking says it (see [Masking](#masking))
  - **Delete**: the records go to the org's recycle bin, with what the org
    deletes along with them (a contact's tasks, an account's contacts and
    opportunities). Records stay in the recycle bin until it is emptied. A
    record someone else changed since the erasure read it, looked at again
    right before each call, stays, and so does what it hangs from, which the org
    would delete it with: both are counted as refused, with why. Look at what
    changed, then erase again
- Both start with a review that writes nothing: the fields each object would
  have overwritten and how, or how many related records the org would delete
  along with them, counted over the first 30 relationships that cascade to an
  object people work with; past them, or where the org would not count, the
  objects are named as not counted, and they are deleted all the same. The
  records the org will refuse to delete are counted apart, with what keeps them
  and what to do: an entitlement under an account, a case under an account or a
  contact, an activated order, the customer or partner user of a contact. An
  activated order keeps its account and its contacts there, and stays itself with
  its products, until you set it back to Draft in Salesforce. Those that only may
  keep a record there — a contract under its account, an
  opportunity closed won — are said so. **Delete these records too, before them**
  adds what keeps them to the erasure, which deletes it first, and reviews the
  whole again. One erasure takes at most 200 records of an object, and 10 objects:
  the records past that are named, to delete in Salesforce first. An erasure in
  place deletes nothing, so nothing holds it back.
  A record the org refuses all the same is named by its Id, with what to do and
  the org's own words. What is deleted
  along runs none of its delete automation, and the review says so: Salesforce runs
  no flow or trigger on a record deleted with its parent (on a scratch org, a
  task deleted with its contact and contacts deleted with their account ran
  neither the before delete flow nor the delete trigger of their object, each
  of which ran on their own delete), so none of it is read or asked about,
  counted or not. Then a confirmation armed by typing the org's name, which
  lists what the org runs as the records themselves are written over or
  deleted, as a masking's or a cleanup's does (see
  [What the org runs as DataOps writes](#what-the-org-runs-as-dataops-writes)),
  then **Production Guard**:
  refused on production for a delete, a confirmation where the org's tier
  asks for one. An erasure is listed in Live Operations while it writes,
  where Cancel stops it before its next call to the org: what it did by then
  is logged with the request, and the rest is left as it is. Every erasure is
  recorded in the audit trail (Reports), one you cancelled as cancelled
- An erasure in place says, in its review, what field history and the posts of
  the feed keep of the fields it overwrites for the person's records, and its
  confirmation offers to delete them once it has written, where the user may
  (see [Field history](#field-history)). Its own writes make no post in the
  feed. Left there, those posts are counted at its end
- **The texts that name the person**, since 1.96.0. The fields go, and up to
  1.95.1 the sentences beside them stayed as they were: a description still
  said "called from (212) 555-0199" under a made-up name. The names, email
  addresses, numbers, street and birth date the erasure writes over, and the
  number of an identity or a contract among them, are now looked for by what a
  masking of everything reads a text with, in two places: the texts of the
  records erased, and those of the records that point at them -- cases, tasks,
  events, emails, comments, posts, notes, and any object people work with whose
  lookup names the person -- with the comments and emails under those.
  - **In place** they always go. A name becomes the one made up for the person,
    a number or an address an invalid one, and what has nothing made up becomes
    `[REDACTED]`. A text that says nothing of the person is not written, though
    it holds the address of someone else: "Bill to accounts@buyer.example" on a
    deal of theirs stays. In a text of another record only what is theirs goes:
    what their fields hold, however it is typed, and an email address made of
    their name. In a text of their own records that names them, any other email
    address, phone or account number goes too: "called from his new number" is
    theirs as often. A town or a postal code goes from the text of another
    record only beside the person's street: "Reading" alone says nothing of
    them. The texts of other records are written first: once the person's own
    are, nothing would say whose they were
  - **A delete** leaves the records that stay as they are, and its review says
    which of their texts still say who the person was. A box of the
    confirmation, **Take the person out of these texts too, before the records
    are deleted**, has them replaced first. What the org runs on these records
    as they are written over is then listed with the rest
  - The review and the result name each text by its object, its field and how
    many records hold it, those left with why: a field the user may not edit,
    an email sent or received, which Salesforce lets no one change, a value
    records are found by (an External ID, a unique field), a text the org
    refused. A record the org refuses for its text is sent again without it, so
    that its other fields are erased all the same
  - **Another person keeps who they are.** Whoever reports to the person, is
    married to them or works for them points at them too, and may share a first
    name, a last name, a phone or a street with them. On a contact, a lead, an
    account, or a record of a custom object of people that points at the
    person, the name, address, phone and email fields are never written, nor is
    the name of an account; what is written about someone there, a title or a
    description, is read as any text is. Where such a field holds the same
    value as the person's, the review and the result name it as left: if the
    record is the person's too, a second contact of theirs, include it in the
    erasure
  - A word that is one of the person's names and may be something else, "rose"
    in "three dozen rose bushes" for a Rose, stays: the review and the result
    name the text to read yourself. So do they where an address or a number may
    be theirs and no field of the records erased holds it: one that stays in a
    text of another record that names them, or in a text of their own that
    names nobody, "New number: (212) 555-0199"
  - Of one object, 10,000 records that point at the person are read, the newest
    first, and an object past 30 relationships is not: both are named. Each
    text is read again right before it is written, so what someone added since
    the review stays
  - A request from a person is handled on this page alone: no command and no
    MCP tool erases one. What the review and the result say here, **Save the
    log** gives in counts
  - Not read: the files and the notes kept as files (`ContentNote`), a record
    that names the person and points at none of their records, and the user of
    a portal, who signs in under those names
- **What other records say of the person.** A record that pointed at the
  person, and points at someone else since, still names them: the case whose
  contact they were, the account they worked for, in its field history and in
  the post its feed made of the change. Neither goes with the person's own
  records, overwritten or deleted, so the review of both ways looks for them
  before anything is written -- after, nothing would tell whose they were --
  and says, per object, how many lines and posts name the person:
  - Of each object whose lookups point at an object of the records ticked, the
    last 20,000 lines of field history a lookup wrote and the last 5,000 posts
    are read. Past them, the review says there may be more; an object the org
    refuses is named, with why and what to do. One describe of the org's
    objects, and one describe and one read or a few per such object: a review
    takes that much longer. An object whose history lists something else than
    the changes of its fields, an approval or a guided action, is not among
    them
  - A line or a post is the person's by their Id: Salesforce writes two lines
    for a lookup, one with the Ids, one with the names, and the second goes with
    the first; what a post says of one lookup is read together the same way.
    One that holds the Id of someone else of the same name is left. One that
    holds a name and no Id is counted as theirs, and may be about someone else
    of that name: the review says how many are, object by object, and beside
    the box, which deletes them too
  - The confirmation's box deletes them, for good, with the person's own
    history and feed where there is some; the record that says it stays as it
    is. A post people commented on takes the second box: the comments are
    counted again right before each delete, so one left meanwhile keeps its post.
    Where the user may not delete them, the box is not offered and the gestures
    are named
  - Unticked, they stay, and the result says how many, and how many of them
    people commented on. Tick it the first time:
    once the person's records are overwritten or deleted, a later search does
    not find them by what they held
  - Of a task or an event it erased, the result says that the history of
    activities was not read, and of lines it deleted, that Field Audit Trail
    keeps its own copy (see [Out of reach](#field-history))
  - The comments people left on the steps of an approval
    (`ProcessInstanceStep.Comments`) may name the person, and are not read: the
    result says so. They show in the approval history of each record, and
    `SELECT Id, ProcessInstance.TargetObjectId, Comments FROM
    ProcessInstanceStep` lists them. The API of Salesforce neither changes nor
    deletes one
- **A reading the org refuses** -- the records of an object, a field, a
  history -- is said in words, with what to do: a field or an object the user
  of the connection does not see, too much to read at once, no API request
  left. The code Salesforce gives stands beside them, never the statement it
  refused
- A copy of the org taken before the erasure still holds the person's
  records -- a backup, a checkpoint and the journals of its rewinds, a
  snapshot of the command line or of an environment's mask resource -- and
  restoring or rewinding to it brings them back. Once anything was erased,
  the section lists what this machine keeps of the org and offers to delete
  the backups and the checkpoints (see
  [What this machine keeps of an org](#what-this-machine-keeps-of-an-org)).
  A checkpoint a take, a rewind or an undo is using stays, and the section says
  so: delete it once that has ended. A checkpoint kept is not rewound to unless the people erased since are
  accepted back (see [Checkpoint](checkpoint.md#the-preview)), nor is it
  replayed into another org, nor any checkpoint into the org the person was
  erased from, nor a rewind made before the erasure undone, without that
  acceptance: every erasure, and every masking run, keeps before it writes and
  as it ends its date and the objects or the `Object.Field` it wrote, never a
  value nor an Id, beside the org's checkpoints

**Request log.** Each request is logged on this machine: when it was opened,
what its searches found, when it was exported, how it was erased, and of the
texts that named the person how many were replaced and how many left. Counts
and object names only — never an identifier, a record Id or a value — so the
log can be saved as a file and handed on. It keeps the last 500 requests.

What is typed in the search stays on the page: the extension searches with it
and keeps none of it, in the log or in its output channel. The records a
search found are held by Id, in memory, for the last 20 requests of the
window, so an export or an erasure only ever acts on what a search found;
after a restart, search again.

### Cleanup

Find the records nobody needs, and export or delete them beside what the
scan found, which also says how filled each field is (see
[Data Quality](#data-quality)). Pick up to 10 objects and a number of days, and
**Scan**:

- **Not modified for a while**: records whose `LastModifiedDate` is older than
  `LAST_N_DAYS:n` (365 days by default)
- **Records without their parent**: a lookup counts as one the business relies
  on when **at least 90% of the object's records fill it**; the records that
  leave it empty are listed. Only a lookup a person fills, that points at one
  object, and that the org lets be empty, is looked at: a required lookup is
  never empty, and one to a user, a queue or a record type names no parent. Of
  a lookup only person accounts hold (`…__pc` on an account), the person
  accounts alone are counted, listed and deleted: a company, which cannot hold
  it, is no orphan
- **Extra copies of a repeated value**: the duplicate search, by `Email`,
  else the record's name, or any field picked, the values most repeated listed.
  A delete keeps,
  for each value, the record modified last, and deletes the other copies. It
  does not merge them: what points at a copy is deleted with it or left
  without it

Of events and tasks, the scan counts those a person sees once each: neither the
copies Salesforce keeps in the calendars of the users an event invites, which
share its subject and go with it, nor the row that stands for a whole series,
whose deletion deletes every occurrence.

The scan counts, one query a check, and reads no record. Each recommendation
can be:

- **Exported**: every field of the records it names, to a JSON file you pick
- **Deleted**: a review first says how many records go and how many records of
  other objects the org deletes along with them (counted per object people
  work with, as an erasure counts them; the org's own history, sharing and
  feed rows are not), which of them the org will refuse to delete and for which
  records, and that what is deleted along runs none of its delete
  automation, then a confirmation armed by typing the org's name, which lists
  what the org runs as the records themselves go, then **Production Guard**.
  Deleted records go to the recycle bin. A delete is listed in Live Operations
  while it runs, where Cancel stops it before its next call of 200 records, the
  records deleted by then said. Every delete is recorded in the audit trail, one you cancelled as
  cancelled

Knowledge articles are not cleaned up: Salesforce deletes a version only with
its article, every version with it, which a cleanup does not. `sandforge cleanup
--objects Knowledge__kav` says so and exits `1`, with none counted. Delete
the records of the run that wrote them, or delete the articles in Knowledge.

`sandforge cleanup --dry-run` says the same of each object: how many of its
records the org will refuse while others depend on them, which others, and what to
do first. What an object named before it in `--objects` holds back is not said:
it goes first, but for the records of it the org refuses too. An activated order
is counted as one the org refuses, until its status is back to Draft. The dry
run then exits `3`, as the cleanup would, and `--json` gives `blocking`,
`heldBack` and `activated` per object. A cleanup names each record the org
refused by its Id (`refusedRecords`).

`sandforge cleanup` asks what the panel asks of a sandbox marked **Staging** in
the extension on the same machine, before its first delete: at a terminal the
org's alias is typed once what it found is said; with nobody to answer it is
refused (`STAGING_UNCONFIRMED`, exit `1`, nothing deleted) unless the line gives
`--accept-staging`, and its dry run says so.

Right before each call, the cleanup reads again who last changed its records,
and when. A contact someone else changed since the cleanup read it, or while its
delete waited out a broken connection, stays, counted refused. So does its
account, whose delete would delete it too: the cleanup counts it `kept`, says
why, and exits `3`. The accounts still to go are read so before the delete of
their contacts too, which may date them as the cleanup's own user: one someone
changed stays. When Salesforce does not say what the contact hangs from,
nothing more is deleted. What someone changes in the second or two between that
read and the delete goes to the recycle bin with the record
([what it can tell](../forge-reference.md#read-again-right-before-each-delete)).

An email that names a task the org does not hold cannot be deleted by anyone, nor
the case, the contact or the account it is on, and Salesforce refuses with it every
other record of its call (`UNKNOWN_EXCEPTION`). The delete of a cleanup, like that of
an erasure, sends the others again without it, by up to 500 calls more, and names the
email that holds each record left: [how to find such emails](../upgrading.md#to-1960).

A delete takes **at most 1,000 records at a time** (stale records the oldest
first); run it again for the rest. An export takes 1,000 at a time too, and
**Export the next 1,000** carries on past the records the last one took, in the
same order: run again, it exported the same first ones. The records are read again when
the delete runs, so a record modified since the scan is no longer stale and is
left alone. There is no scheduled cleanup, no archive, and no delete by a query
of your own.

### Empty objects and Empty the org

The two sections of the **Emptying** tab delete every record of whole objects,
where Cleanup's recommendations delete the records a scan found. Opened from
Forge's **Empty these objects first** or Quick Sync's refusal, the tab picks
the objects named, brings **Empty objects** into view and gives it the focus. Both read the org
first and say everything before a button to delete exists; both send the
records to the recycle bin unless asked to delete them for good, keep a
journal on this machine, and offer **Undo**.

#### Empty objects

Pick objects among the org's: every record of each goes, with what the org
deletes along with them (an account's contacts and opportunities, a contact's
tasks), counted per object. A record of an object you did not pick whose
lookup refuses the delete of its parent is named as blocking, with its object,
field and count: an account's entitlements among them, which the org refuses
the account's delete for though its describe says they go along, and its
opportunities closed won, which keep it as long as they live. What blocks
stays, and so do the records it names: neither is counted among what goes,
and the records of an object you picked that it keeps are said apart. Emptying
`Event` counts the copies Salesforce keeps of an event in the calendars of the
users it invites, each a record of the org: they go with their event, and Undo
brings them back with it.

#### Empty the org

Every object people work in, read by the rule a checkpoint and a clone of the
whole org read it by, less what is never touched: users, profiles, permissions
and the rest of setup, Chatter, field history, sharing, change events, big,
external and Data Cloud objects, Knowledge versions, platform events, the
records only Salesforce creates, the org's configuration kept as records — its
flows and their versions, orchestrations, settings, definitions and libraries
of files, read from the describe (no record the data API creates) and from
the name — and the standard price book, kept whatever is asked. Custom settings, files and
attachments, the objects of managed packages, and the objects whose records
Salesforce does not bring back from the recycle bin on their own (a price, an
opportunity's product, a contact's role) are emptied only when asked; what
those last hold under a record emptied is deleted along with it all the same, and
comes back with it. Objects can be left out by name. Every object left out is
listed with why. A sandbox marked **Staging** is refused the whole org: pick
its objects instead, which Production Guard asks about. The command line
refuses it too, on the machine whose editor marked it, and the whole of any
Partial Copy or Full sandbox, marked or not ([below](#from-the-command-line)).

#### Before anything is deleted

**Simulate** comes first, a dry run of the whole scope, and says:

- per object, in the order the run takes them, the records it deletes, and
  per object the records the org deletes along with them — read first by
  each lookup to an object emptied, then by longer paths, a few per object:
  a count whose paths were not all read says at least, and through which
  objects they went;
- what blocks a delete — a case under an account, an entitlement, an
  opportunity closed won —: it stays, and so do the records it keeps and
  everything that hangs from those, which is neither counted among what goes
  nor said beyond Undo;
- what will likely be refused, or what the run does first so that it is not:
  an activated order is set back to Draft before any delete — never one under
  a record what blocks keeps, which stays as it is —, the standard
  price book is kept, a direct relation of a contact to its account is deleted with
  its contact, and a person account's contact with its account, never sent
  on its own. Emptied without the contacts, the relations go but for the
  direct ones, which stay: they are left out of what goes, and an emptying
  that finds no others sends nothing and says so. Where contacts going with the accounts emptied are related to
  other accounts too, it counts those relations: Salesforce refuses an
  account while one of its contacts holds one, so the run deletes them first,
  once the org refused an account for them, and sends that account again. An
  account another record keeps — a case, an opportunity closed won — stays,
  and so do its contacts and all their relations;
- what no undo would bring back: records Salesforce requires to go before a
  record they name, such as an opportunity before the price book its lookup
  restricts, an entitlement before its account, or a custom price, which
  is deleted with its book before its product when both are emptied; the relations
  of contacts to other accounts (`AccountContactRelation`), which do not come
  back once their contact and that account are both deleted; and what an object
  whose records Salesforce does not bring back sends by its own pass.
  A record lost under two lookups is counted once. The run is refused until
  that is accepted;
- the API requests and Bulk API batches it takes against what the org has
  left today — the dry run's reads of the org, the run's own read again
  before its first delete, and its deletes — about how long it runs, and how
  many records it sends to the recycle bin, against what the bin is
  documented to hold;
- for a user without View All Data and Modify All Data, each object they are
  not proven to see whole: its records they cannot see are neither counted
  nor deleted, though those deleted along with their parent are deleted too;
- what the org runs as it deletes, its emails, and what a mute would keep
  quiet, as every DataOps act reads them;
- what Change Data Capture publishes as they go: each object emptied that the
  org selected for it publishes a change event for every record deleted, and
  for every record Undo brings back, which what subscribes outside the org
  may receive and no permission keeps in; and the Apex triggers and flows of
  the org on those events, which run once the delete is committed, as the
  Automated Process user, out of the mute's reach. Said as Forge says it
  ([What Change Data Capture publishes](../forge-reference.md#what-the-target-runs-as-the-clone-writes)),
  never asked about, and absent when nothing applies.

A run is refused before its first delete, every refusal said at once:

- a production org, by its registration or by what the org says it is, with
  no setting, override or flag that lifts it;
- another act of this machine writing to the org or holding its lock — a
  checkpoint's take, a rewind, an undo, another emptying;
- the org's last emptying stopped part way: resume it or undo it first;
- someone other than you changed records of these objects in the last hour,
  unless their work is accepted to go: the simulation names each of them and
  when they last changed a record, beside the box that accepts it, and the run
  takes the work of those it named alone — anyone else at work by then
  refuses it;
- more API requests or Bulk API batches than the org has left today;
- what fires, or its emails, not accepted, or the mute refused;
- a checkpoint asked first that cannot be taken, past 500,000 records or the
  disk's room among them;
- the org changed since the simulation beyond what it showed: an object it did
  not show, more records going along, more that no undo would bring back, or
  a user who now sees less. Records of the objects emptied made since the
  simulation are left, and counted. An object whose records have no
  `CreatedDate` is read by the stamp of their last change, `SystemModstamp` or
  `LastModifiedDate`: those changed since are left and counted too, which the
  simulation says of it. An object with none of the three is left out, with
  why, before a record of it is counted: nothing would tell what someone made
  since from what was confirmed.

Then Production Guard is asked, a delete or a delete for good, and the run
holds the org's lock to its end. Each object goes by REST calls of 200 under
10,000 records, by Bulk API 2.0 jobs of at most 50,000 from there. A parent
goes before its children wherever they go along with it, so that **Undo**
brings the whole tree back; children go first only where Salesforce requires
it, and each such pair is kept in the journal. A delete Salesforce refuses for
a record still hanging from it is sent again in later rounds. Right before each
call or job, the run reads who last changed its records, and when: one someone
else changed once the run had read the org stays, the work of people you
accepted included, and is counted refused (`CHANGED_SINCE_SENT`), as is what it
hangs from when that one was still to go: run the emptying again to delete them.
So does one changed while its delete, the network broken, waited to go again. A
record that goes along with its parent is not read: a contact someone changes
as its account is deleted goes with it. The simulation counts these reads. The run is
listed in Live Operations, whose **Cancel** stops it before its next call or
job, and recorded in the audit trail as a cleanup delete, its details saying
an emptying; its undo is recorded as an emptying undo. The simulation the run
acts on is kept a day on this machine, as a rewind's is: a window reloaded
meanwhile still empties as it showed.

#### Delete for good

Asked to delete for good, nothing goes to the recycle bin and no undo brings anything
back: what is deleted along is deleted for good too. It needs the user's **Bulk
API Hard Delete** permission, off by default, for administrators too: the dry run reads it, and without it the run is refused before
anything is deleted. A delete for good always goes by Bulk API job, which the
org refuses as it is opened without the permission. The records of a job whose
answer is lost, or that the org never had, go again once the rest has gone, and
those the org could not lock within seconds, in another job: the run reads
their dates first, and one another user changed meanwhile stays, counted refused
(`CHANGED_SINCE_SENT`). When the org does not answer that read, none of them
goes, and the run says why.

#### Undo, and a run stopped part way

**Undo** brings back from the recycle bin what the org's last emptying
deleted, parents first, while the bin holds them, and names what could not
come back: records emptied from the bin since, records only Modify All Data
brings back, and, once the run went through, what its simulation said no undo
would bring back. An activated order, set back to Draft before its delete, is
given its status back once everything is back, an update the org's automation
fires on, asked about first as the rest is; one the org will not give back is
named, and the undo ends **partial**. A masking left stopped is told of what
comes back ([Told of what comes back](#told-of-what-comes-back)). An earlier version kept no status: the
undo of an emptying it ran names each order it brought back that is in Draft,
which may have been activated before, and ends **partial** too; with none, it
says nothing of orders. It reaches the org's last emptying alone: once a run ends,
the journals of the org's earlier ones go. The simulation of an emptying says so
beforehand, while the one before it can still be undone (`endsUndoOf` under `--json`):
undo that one first to bring back what it deleted. It is refused for a run that
deleted for good.

A run killed, or whose connection broke, as it deleted leaves the org to go on
with that delete: a Bulk API job until it ends, a call for ten minutes at most.
Its undo is refused meanwhile (`RUN_WRITING`; `retryAt` under `--json` is the
time to ask again, when it can be told), the job or the time named, and the run
can still be undone: undone at once, it would end so, and what the org deletes
next would go after it. Undone after that, it brings back what that delete took
with the rest, whatever a second try of the run was answered. It is refused the
same way after a run cut off as it set orders back to Draft, for ten minutes at
most: undone at once, it would leave them in Draft.

A rewind of the org and a restore wait for such a call too, and for one of an undo
killed the same way. The next undo that finds in the org what that call was to
bring back, or the run taken up that finds gone what its call was to delete, says
so beside the call: nothing waits for it any more. The same goes for a run taken
up that finds in Draft the orders its call was to set there; for the next
cleanup, the next erasure or the next deletion of what a run wrote, which asks
the org for the records of the call before it sends anything; for the resume of a
masking, which reads them back; and for a restore that finds them holding what an
earlier one, or a masking, had sent. One whose records it had to
bring back or delete itself is waited for still, ten minutes at most: the org may
not have run it yet.

A job the org would not let be read, one another user sent, holds the undo for
the seven days the org keeps it. The refusal names it (`refused.unreadJobs` under
`--json`): look it up under **Setup › Bulk Data Load Jobs**, then press **Ended:
undo again** under the refusal, or add `--accept-unread-job <id>` to `--undo`.

A run stopped part way — cancelled, failed, its process gone — is open: the
org's next emptying is refused until it is taken up, which deletes what is
left of what its simulation confirmed, or undone. One the org stops answering
once it has deleted -- its API requests of the day spent, its session ended --
ends on its result all the same: what it deleted of each object, what it did not
reach, and the org's reason, with **Undo**; on the command line, with the line
that takes it up and the one that undoes it. Taken up, a run whose every
record left the org refuses again ends **partial**, each refusal named in the
org's words, and is closed: what stays stays, and Undo still brings back what
it deleted. What was made in the org since the simulation is left, and a table
emptied since has nothing left to delete. An object that holds more records
made before the simulation than it counted — brought back from the recycle bin
since — ends the run there, **partial** when it deleted anything, and closes it
too: simulate again, then empty what is left.
What people changed in between is asked about first: a run is not
taken up while records of its objects, or of those going along, were changed
since it read the org, or in the last hour, by someone else, or by its own user
later than a minute after its last call, unless that work is accepted to go
(`PEOPLE_ACTIVE`; the box beside **Resume**, `--accept-people-active` with
`--resume`). An Undo brings those records back as they were left, but not those
deleted for good. The journals are kept in
`empty/` under the folder `SANDFORGE_JOURNAL_DIR` names (`~/.sandforge` by
default), where the panel and the command line both read them. Without its
journal there, an emptying is not undone from this machine: one that another
machine ran is undone on that machine, and otherwise what it deleted is
restored from the org's recycle bin, in Salesforce, which keeps it for 15 days
at most.

#### From the command line

`sandforge empty` runs the same handler, with the same guards, journals and
lock ([every flag](../../ci-examples/README.md)):

```sh
pnpm exec tsx packages/extension/cli/sandforge-empty.ts --target DEV --objects Case,Contact --dry-run
pnpm exec tsx packages/extension/cli/sandforge-empty.ts --target DEV --whole-org --exclude-object Lead --yes
pnpm exec tsx packages/extension/cli/sandforge-empty.ts --target DEV --undo <run> --dry-run
pnpm exec tsx packages/extension/cli/sandforge-empty.ts --target DEV --undo <run> --yes
```

It asks no question: without `--dry-run` or `--yes` it is refused, exit `1`,
before any org is reached. With `--yes` it reads the org as its dry run does,
says it all, and empties only when nothing refuses it. `--undo <run> --dry-run`
says how many records of each object the undo would bring back, and
[which of them come back unmasked](#told-of-what-comes-back); it writes
nothing, and does not read which are still in the recycle bin. `--hard-delete` deletes
for good, `--accept-no-undo` accepts what no undo would bring back,
`--accept-people-active` lets go the work of the people the dry run counts
at work in the last hour, each by user Id with their last change, the objects
it could not read that of named beside them — what they change once the run has
read the org stays, unless it goes along with a record deleted —,
`--unrestorable` empties with the org the objects Salesforce does not bring
back from the recycle bin, and `--checkpoint-first` takes a checkpoint first.
With `--json`, `apiRequests` gives `estimate`, what the dry run priced — for
`--undo` and `--resume`, what they were priced at before their first write —,
and `sent`, every request the command sent the org — connecting it, the `sf`
commands that load it among them, its dry run and its run, a mute's
permission sets among them — counted as the org counts them, a Tooling
request twice and the identity URL on the login host not at all, `byPhase`
naming its parts: `connection`, which the estimate leaves out, then `dryRun`
and `run`, or `undo`;
`--accept-automation`,
`--accept-emails` and `--mute-automation` are every DataOps script's. Its
`change data capture:` lines say what Change Data Capture publishes as the
records go, under what fires, and `automation.automation.changeEvents` gives
it, refusing nothing. Exit
`0` done, `1` refused before anything was deleted, `2` a bad command line, `3`
records the org refused, `130`, `143` or `129` stopped by a signal, the journal
kept: `--resume <run> --yes` takes the run up.

A sandbox marked **Staging** in the extension on the same machine is refused
the whole org here as in the panel, `--whole-org` and a `--resume` of such a
run alike (`STAGING_ORG`, exit `1`, no record read), and no flag lifts it. Its
objects picked with `--objects`, which Production Guard asks about in the
panel, need `--accept-staging`: without it, the dry run says that a run would
be refused and the run is (`STAGING_UNCONFIRMED`, exit `1`, nothing deleted).
On a machine whose editor never marked it, a CI runner for one, the command
cannot know: so it refuses the whole of a Partial Copy or Full sandbox, marked
or not, read from its data storage — past the 1 GB of a Developer Pro
sandbox — (`COPY_SANDBOX`, exit `1`, nothing read). Empty it whole from
DataOps Emptying, or pick its objects. A Developer or Developer Pro sandbox
not marked and a scratch org are emptied whole, and `--undo`, which deletes
nothing, is never refused for the mark. The MCP server's `empty_preview`,
`empty_run` and `empty_undo` run it ([MCP](../mcp.md)).

### Data Quality

Cleanup's **Scan** measures how the records of the objects picked are kept,
beside what it finds to export or delete. Quality was a tab of its own, with
the same picker, the same number of days and the same queries; the counts are
read-only:

- Pick up to 10 objects of the selected org on the Cleanup tab -- the list is
  the org's objects a record can be created in, the same one Seed offers -- and
  a number of days
- **Fill counts.** For every field a person or an integration fills in, how
  many records hold a value, and the share of the total. Fields filled on fewer
  than half of the records are listed as mostly empty, and a field no record
  fills is flagged. Checkboxes, formulas and the fields the org keeps itself
  (the Id, the audit stamps) are left out: a checkbox is never empty, and
  nobody types the others
- **Required fields left empty.** Fields the org requires on a new record --
  required at insert by the describe, or by the platform whatever the describe
  says -- that some existing records leave empty. Validation rules are not
  read, so a field only a validation rule requires is not flagged
- **Fields of person accounts.** In an org with person accounts, the fields of
  an account only they hold -- the parts of the name, `PersonEmail`, a
  contact's custom fields as `…__pc` -- are counted out of the person accounts
  (`IsPersonAccount = true`), and the result says of how many: a company's
  account, which cannot hold them, does not leave them empty
- **Likely duplicates.** The values of a key that more than one record carries,
  most repeated first. The key is `Email` when the object has one, else the
  record's name; any field the org can group by can be picked instead, and
  picking one rescans that object alone. Records with no value are not
  duplicates of each other
- **Stale records.** How many records nobody has modified in the number of days
  given (`LastModifiedDate` older than `LAST_N_DAYS:n`, 365 by default)

How it counts, and where it stops:

- Every figure is a count the org makes: `SELECT COUNT()`, `COUNT(field)` and a
  `GROUP BY … HAVING COUNT(Id) > 1`. No query returns a record and nothing is
  written, so a scan needs neither a backup nor a confirmation, and the number
  of queries it sends depends on the fields, never on the number of records.
  The org still counts every record: on a very large object a count can run
  long enough for the org to stop it, and the result then says so
- Counts cover the records the connected user can see
- At most 100 fields are counted per query, the most one query may alias; an
  object with more takes several queries
- A multi-select picklist cannot be aggregated, only filtered, so it takes a
  query of its own; past 20 such fields per object the rest are listed as not
  counted rather than queried
- A field the org can neither aggregate nor filter -- a long or rich text area,
  an encrypted field -- is listed as not counted: only reading the records would
  tell, and the scan reads none
- A duplicate search reads at most 2,000 repeated values: an aggregate query
  cannot be paged, and the org refuses one past 2,000 rows. When the search
  reaches that limit the result says the counts are a floor. The 20 most
  repeated values are shown
- An object the org will not describe or count is reported as failed, and the
  others are still scanned; a check the org refuses on one object shows what
  the org said, next to the checks that ran
- The lookups an orphan is found by are counted first, so the 20 single-field
  queries never leave one uncounted for the sake of a fill rate

### What the org runs as DataOps writes

A masking updates every record of its objects, a restore brings back from the
recycle bin what was deleted since the backup and writes the backup's values
over the rest, and a cleanup deletes: each fires what the org runs on that
write, its record-triggered flows, Apex triggers, Process Builder processes and
workflow rules, emails among them. Before its first write, each reads it, as
Forge, Sync, Seed and Frozen Dataset do:

- **What fires**, object by object and write by write: on update for a masking
  and a restore, after undelete for what a restore brings back, before and
  after delete for a cleanup, and what could not be read. A Cleanup delete and
  an erasure by delete read it on the records they delete themselves, not on
  those the org deletes along with them, which their review counts: a record
  the platform deletes with its parent runs none of its delete automation. On
  a scratch org, a task that went with its contact ran neither its before
  delete trigger nor its before delete flow, though each refused the task's
  own delete; contacts that went with their account ran neither the before
  delete flow nor the after delete trigger of Contact; and Salesforce has no
  flow that starts after a delete. The same holds for what their review could
  not count. `sandforge cleanup` reads it on the objects it names, as the page
  does, and says that what the target deletes along with them is deleted too,
  uncounted, running none of its delete automation
- **Duplicate rules**: the active ones of what a masking, a restore or an
  erasure in place writes over, named; each then says what they wrote during
  it for the records it wrote (see [Masking](#masking))
- **The emails**, counted against what the org has left today of its single
  and workflow emails: past them, the write is refused (`EMAILS_EXCEEDED`),
  whatever is accepted
- **Whether the org delivers them**, read with one line of anonymous Apex that
  sends nothing, only when something that still runs may send one, never in a
  production org: see [Will a run make the target send emails?](../faq.md#will-a-run-make-the-target-send-emails)

In the panel, Apply's and Resume's confirmation, Restore's question, the
Cleanup delete's confirmation and a subject request's Erase confirmation list
it before the org's name is typed, and wait for it; the box **Mute the target's automation for this run** sits under it
when the org's own bypass silences something of it, on any org but a
production one, whose automation is never muted, and on an org that
delivers the emails, a box lets them go, which the confirmation itself never
stands for. On the command line, `sandforge dataops anonymize`, its
`--restore`, `sandforge backup --restore` and `sandforge cleanup` say it
before they ask or write, and write nothing without `--accept-automation` when
something fires or could not be read (`AUTOMATION_NOT_ACCEPTED`), nor without
`--accept-emails` when the org delivers what still runs sends
(`EMAILS_NOT_ACCEPTED`); an org the network did not reach as its automation
was read refuses whatever is accepted, to be tried again
(`ORG_TEMPORARILY_UNREACHABLE`); `--mute-automation` keeps quiet what the org's own
bypasses keep quiet, under a lease, as every other module's runs do (see
[Muting the target's automation for a run](../faq.md#muting-the-targets-automation-for-a-run)),
and is refused on a production org (`MUTE_PRODUCTION`), where no refusal
offers it.
In a sandbox marked **Staging** in the extension on the same machine, a
masking and a restore that write over more than 10,000 records ask first, as
Production Guard does in the panel: their question says what the sandbox is,
and with `--yes` they are refused, nothing written, until the line gives
`--accept-staging` (`STAGING_UNCONFIRMED`, exit `1`).
A dry run says all of it, and what a real run would be refused for, exit `1`.
With `--json`, the masking's and the restore's answer carry it as
`dataops:automation:response`, the cleanup's under `automation`; a masking
refused for it, or for a production org, says its code under `refused`, and
its dry run under `wouldBeRefusedCodes`, beside their words under
`wouldBeRefused`. With them, in a masking's dry run, go the refusals of the
masking itself, each under the code its run is refused with: an object of more
records than a snapshot holds, an encrypted field the user reads masked or an
object the org would not read (`SNAPSHOT_NOT_TAKEN`), one it would not count
(`COUNT_FAILED`), a set left open (`SLICE_RUN_OPEN`), too many slices
(`SLICES_EXCEEDED`), a disk too short for them (`SLICE_DISK_SHORT`) or a
`--max-requests` that does not reach the first (`MAX_REQUESTS_TOO_LOW`), a field
history that cannot be deleted (`HISTORY_NOT_DELETABLE`), a field the org does
not show the user (`MASKING_FIELDS_UNSEEN`) or it may not edit
(`CRUD_FLS_DENIED`), an object no rule masks (`MASKING_MASKS_NOTHING`), nothing
to mask but emails sent or received (`RECORDS_NEVER_CHANGED`), and another
masking of the org under way on this machine (`MASKING_UNDER_WAY`,
which `--accept-other-masking` accepts), named under `otherMaskings`.
A real run gives its code under `refused` and on its line
`refused (CODE): …`, whether it is refused before its question or as it
begins: the second of two maskings started together, a set left open. Per
object, its line and its answer count apart the records masked and those that
held nothing to mask (`nothingToMask`, which `processed` includes).
A masking
of a production org is refused by the command line before anything is read
of it (`refused (PRODUCTION_TARGET)`, exit `1`), and its dry run, which only
reads, says that refusal with the others. So is a `--restore` into one,
before any snapshot is read or written back, its code under `refused`: a restore
takes no dry run, and `dataops verify` is what reads the org against a
snapshot. It was the question of Production Guard, answered no on a command
line and said as a cancel by the user, under no code. A pipeline's
Anonymize step reads it before its first write too, and is refused the same
way, nothing masked, unless the step's own settings accept it:
`acceptAutomation`, `acceptEmails` and `muteAutomation`, each off by default,
as a Rewind step's; an Approval step stands for none of them (see
[Automation](automation.md)).

## Tips

- Leave **Keep the values first, so Restore can put them back** ticked in Apply's
  confirmation, or **Create backup** beside the template before masking: the mask is
  applied in place and, without either, cannot be undone
- An object holding more records than one backup does is no reason to untick
  it: tick **Mask in slices** as well, and each slice is backed up just
  before it is masked
- A backup can only be restored into the org it was taken from, so keep one
  backup per org rather than one per project
- Check the Backups tab for the backups this machine keeps of the org, its
  count on the tab, and those a cap or a failed read left partial
- A backup reads only the objects the templates mask: before a Seed, Sync or
  Forge run, take a checkpoint instead (the Backups tab's **Take a checkpoint**
  opens Checkpoints on one), which **Rewind…** returns the org's data to
