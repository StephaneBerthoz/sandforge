# Checkpoint & Rewind

Keep the state of an org's data at a moment on this machine, and return the org to it later. Take a checkpoint before a test session, a demo or a training; afterwards, Rewind puts the data of the org back as it was at the checkpoint, whoever changed it since -- you, your testers, flows or integrations. Records created since are deleted, records changed since get their checkpoint values back field by field, and records deleted since come back from the recycle bin with their original Ids -- or, once the bin no longer holds them and you accept it, are made again from the checkpoint with new Ids. Before it writes anything, Rewind shows what it will change, who last changed it, what the org runs in answer and what it cannot take back; it keeps what it changes, so a rewind can be undone; and once through, it reads the org again and names what still differs, with why.

<!-- how-to:start: written by scripts/sync-module-howto.mjs from howTo.checkpoint in packages/webview/src/i18n/locales/en.json -->

## How to

1. Pick a sandbox, scratch org or Developer Edition in the org list at the top.
2. Click Take a checkpoint, read Before it runs, click Take the checkpoint, then Done.
3. To return the org to it, click Rewind… on the checkpoint's row: the preview writes nothing.
4. Tick any box the preview asks for, click the Rewind button naming the org, type its name, Confirm.
5. Org refreshed or expired? Click Replay into… on its row, Simulate, tick any box asked, then Replay.

**Tip:** Rewind undoes everyone's changes since the checkpoint, not only yours. Undo this rewind takes it back for up to 15 days.

<!-- how-to:end -->

A DataOps backup is a copy of some objects: its Restore writes the copy back and brings back deleted records, and never deletes what was added. A checkpoint is the state of an org's data at a moment: its Rewind deletes what was added, gives back what changed and brings back what was deleted, whoever did it -- with View All Data and Modify All Data; with View All and Modify All per object, a record another user deleted is named and left in the recycle bin, as only those two permissions restore it.

Before you start, know four things:

- **It undoes everyone's work since the checkpoint**, not only SandForge's runs: every record created, changed or deleted since, in the objects the checkpoint holds, by any user, flow or integration. The preview says who last changed what before anything is written.
- **Never on a production org.** A checkpoint is taken of, and a rewind writes to, a sandbox, a scratch org or a Developer Edition org only; the edition is read from the org itself as well as from SandForge's list of orgs, an edition it cannot tell counts as production, and no setting or flag lifts the refusal. The user SandForge connects as needs **View All Data and Modify All Data** to import, and for a rewind to put back what anyone changed, whoever it was: without them, a record the user cannot see would read as deleted. A take without them holds only the objects SandForge can prove the user sees and puts back whole, with **View All and Modify All per object** -- on the object, or, for an object with no permissions of its own such as a case's comments, on every record it hangs from -- and leaves out each other object, named with why: tasks and events, products and price books, files and custom settings always. An object picked by name that is not proven refuses the take. A preview, a rewind and an undo by such a user read those permissions again, whoever took the checkpoint: an object no longer held is not read, and is left as it is; what another user deleted since stays in the recycle bin, named, as Salesforce brings back someone else's deletion for a user with Modify All Data alone; a rewind whose deletions take along records of objects the user is not proven to see -- a private task under an account created since -- is refused until that is accepted; and an undo takes back the user's own rewind alone. A checkpoint that keeps custom settings asks for **Customize Application** too, at the take, the preview, the rewind and the undo: View All Custom Settings lets a user read them, never write them.
- **It rewinds data, not configuration.** Metadata, users, setup, the content of files and what already left the org are out of its reach; the files attached to the records it holds are rewound with them, their content aside: [What a rewind leaves as it is](#what-a-rewind-leaves-as-it-is) lists what it leaves.
- **A checkpoint holds the records' values unencrypted**, personal data among them, on this machine, readable by you alone, for 30 days unless you keep it: [Where checkpoints are kept](#where-checkpoints-are-kept).

## Quick Start

The whole round trip on a Developer Edition org, in about a minute:

1. Open **Checkpoints**: in the launcher's **Protect and restore** group, or **SandForge: Open Checkpoints** from the Command Palette, or `G` then `K` in the panel. Pick the org.
2. **Take a checkpoint**: keep the name it offers, or pick **Before UAT**, **Before demo**, **Clean baseline**, **Before refresh** or **Testers' start**; keep **Everything people work in**; read **Before it runs**, then **Take the checkpoint**.
3. In Salesforce, create a record, change two and delete one.
4. **Rewind…** on the checkpoint's row: the preview reads the org and writes nothing. It shows **1 to delete**, **2 to give back**, **1 to bring back**.
5. **Rewind \<org\>…**, type the org's alias — for an org that has none, its name or Organization Id — and confirm. The result reads that nothing differs among the objects and fields the checkpoint holds.
6. **Undo this rewind** puts the three changes back.

## Taking a checkpoint

**Take a checkpoint** opens the take. Nothing of the org's records is read until you start it: what it shows before is read from the org's descriptions and counts. **← Checkpoints**, over its heading as over the preview of a rewind and over a replay, goes back to the list; it waits while a take runs.

The moment worth keeping is often right after filling an org. The results of a Seed run (a template, the wizard, a CSV import or a clone from another org), of a Forge clone and of a Frozen load that wrote to a sandbox, a scratch org or a Developer Edition offer **Take a checkpoint now**, which opens this take on that org, ready: the org as the run left it becomes the point to come back to before your testers start. The run itself is taken back from its own results; the checkpoint takes back what everyone does next. It is not offered for a production org, nor after a run that wrote nothing, a simulation included. To keep the org as it was before a run instead, tick **Checkpoint first**: see [Before a run](#before-a-run).

- **The name**: the date and time unless you write one, or one of the five names offered. A name is one line of 120 characters at most. **Keep until I delete it** keeps the checkpoint past its 30 days; **Clean baseline**, **Before refresh** -- the checkpoint a sandbox gets back by a replay once refreshed -- and **Testers' start** tick it for you.
- **What it keeps**:
  - **Everything people work in**, the default: every object of the org the user may query, create, edit and delete, empty ones included, so that what is created there later is caught too. **See the objects** lists them, how many hold records and how many are empty, and the objects of each managed package, by package: they are included, since an industry package's records are data like accounts.
  - **Only the objects I pick**: the objects you tick, filtered by name. With **Contact** among them, an org with Contacts to Multiple Accounts adds `AccountContactRelation`, unless the command line's `--exclude-object` names it: the platform writes a relation with each contact, and a rewind would otherwise keep every contact made since, its relation outside the checkpoint hanging from it.
  - **Left out**, each with why, in the list of the objects left out under the scope. These rules hold for an object picked by name too, a page layout aside: a feed picked is still a feed.
    - Setup and configuration: users, permissions and the rest of setup; custom settings, which are configuration, unless you pick them (below); metadata, which is deployed rather than kept as data; and, in **Everything people work in**, the setup the org keeps as records (permissions, OAuth scopes, license assignments), told by its having no page layout, but for the few related-list objects people work in without one, such as account contact roles and case team members.
    - Chatter and the org's own bookkeeping: Chatter posts, comments and their attachments; history, sharing and change-event objects; the records Salesforce alone creates, such as approvals, Einstein insights, Data.com clean info and invoices, which no permission lets a user create.
    - Kinds a rewind cannot handle: big objects, external objects, Data Cloud objects, Knowledge article versions and platform events.
    - Files: the documents of the Documents tab, shared content kept in folders, as setup is; and a file's versions and links, listed there as held with their file, which the checkpoint holds as it holds attachments.
    - What the user or the org does not allow: an object the user may not query, create, edit and delete; an object the org would not describe; an object the org will not read without a filter, which never fails the take.
    - What it could not keep track of: an object with no `SystemModstamp`, whose changes nothing could tell; an object without a recycle bin, whose deleted records nothing could tell nor bring back.
    - Too large: an object holding more records than the take's limit, left out whole rather than kept in part.
    - What you name: an object picked that the org does not have, a custom setting picked that the org does not have, and an object the command line's `--exclude-object` names.
    - What the user's permissions do not prove, for a user without View All Data and Modify All Data: each object the user does not have View All and Modify All on, nor on every record it hangs from, and tasks and events, products and price books, files and custom settings always, listed apart from the rest, each with why. With **Only the objects I pick**, such an object typed in the filter is named under the objects to pick, with why it can't be picked, rather than missing from the list.
  - **Custom settings (N)**, folded under the scope, none ticked, and not shown for an org that has none: the org's custom settings, each with its kind -- **Hierarchy**, a row for the org's default and one per profile or user, or **List**, rows known by their names -- and its rows, with **Select all**. The ones you tick are kept in either mode, as the command line's `--custom-setting <ApiName|all>` keeps them; a custom setting ticked among **Only the objects I pick** without being ticked here is still left out. Configuration a rewind sets back as the checkpoint holds it, whoever changed it since -- an integration's endpoint, a switch an admin flipped -- is kept only when you ask: once one is ticked, the sentence of what is always left out no longer names custom settings. Keeping them needs Customize Application, and a user without it is refused before anything is read. A user without View All Data and Modify All Data is told under the list, before any is ticked, that one ticked refuses the take; ticked all the same, the refusal names it before **Take the checkpoint**. A custom setting a managed package protects is not seen, and custom metadata types are metadata, never kept.
- **Before it runs**, computed before the button is enabled: about how long the take lasts, how many API requests it sends of the ones the org has left today, how much it takes on this machine and until when it is kept; that it holds the records' values unencrypted, readable by you alone; to ask people to stop working in the org while it is taken; the objects whose deleted records come back only with their parent record (OpportunityLineItem, PricebookEntry, CampaignMember and the like); the fields the checkpoint cannot hold -- a field hidden from the user by field-level security, a classic encrypted field the user cannot view decrypted, or of which the org would not say whether the user can, its words given -- which Rewind will not touch; and, for a user without View All Data and Modify All Data, that the checkpoint holds only the objects the user has View All and Modify All on, per object, and that a rewind by that user leaves what another user deleted since in the recycle bin.
- **Refused before a record is read**, each with its reason: a production org; a user without View All Data and Modify All Data who has View All and Modify All on none of the objects, or on an object picked by name, or, for a checkpoint that keeps custom settings, without Customize Application; another take, a rewind or an undo of the org, or a SandForge run writing to it; more records than the take's limit (500,000 unless **Records at most** or the command line's `--max-total` names another, a million at most); more API requests than the org has left today. An object past the limit alone is left out and named, with the limit that holds it; one past a million records is held by no checkpoint, and a rewind does not touch it: Data Export, in Setup, or a Bulk API query keeps a copy of it.
- **The take**: its moment is the moment it starts, read on the org's clock. It reads the objects children first, each record as it was when its object was read, and shows its progress, also in Monitor's Live Operations, with **Stop**. A stopped take keeps nothing. Once through, it says how many records it holds in how many objects and how much it takes on disk, and warns when records changed while it was being taken: a rewind treats them as changed since. Take checkpoints when nobody is working in the org.
- **What it holds of each record**: the fields the user may create or edit, with its created and last modified dates and who set them, which are never written back; never a formula or a roll-up. Of an opportunity product's unit price and total price, which the org works out from each other and never takes together, a rewind compares and writes the unit price. Tasks and Events are read with the archived ones the platform hides from an ordinary query, so an activity archived since never reads as deleted, and a rewind takes it back as any other. A person account's contact is never deleted, brought back nor given back on its own, as Salesforce allows none of it: its account alone is, compared whenever the contact moved.
- **What it holds of files**: the files attached to the records it holds -- Salesforce Files, enhanced notes among them, and classic attachments -- with the records each is attached to, how it is shared from each, its title, description, owner and sharing settings, and its latest version and size; never a file's content, nor its versions. A file attached to no record it holds -- a user's own, a library's -- is never acted on: a rewind counts it and leaves it. With **Only the objects I pick**, the objects of files (`ContentDocument`, `Attachment`) are added to the objects picked, unless the command line's `--exclude-object` names them, and **Before it runs** says so: without them, a rewind would leave the files attached since. A user without **Query All Files** sees another user's file only through a record it is attached to, or by its Id: the files of other users that no record of the checkpoint is attached to, in a library the user is not a member of say, are not seen, and **Before it runs** says so. The take does not ask for Query All Files, which few admins hold. Once through, it says how many files are attached to its records, by how many links.

## Before a run

**Checkpoint first** (off unless ticked) takes a checkpoint of what a run writes, before its first write, to rewind the run to. Tick it on Forge's Review, Autopilot's review, Frozen Dataset's **Load** tab, Sync's Execute step, Quick Sync's preview, Seed's Execute step, a template's and a scenario's confirmation, the CSV import or the clone's preview; on the command line, give `--checkpoint-first` to `sandforge clone`, `sandforge sync`, `sandforge seed`, `sandforge autopilot`, `sandforge frozen load` or `sandforge checkpoint replay`, with `--checkpoint-keep-days <n>` and `--checkpoint-exclude-object <ApiName>`. The run's result and history then name the checkpoint with **Rewind to before this run…**, which opens its preview, the mute ticked after a run that muted. It is offered on a sandbox, a scratch org or a Developer Edition, and says why not on another org. An emptying of objects or of the whole org takes one the same way, of the objects it deletes records of, what goes along included: ticked in DataOps Emptying, or `sandforge empty --checkpoint-first`, listed as **Before emptying objects** (see [Empty objects and Empty the org](dataops.md#empty-objects-and-empty-the-org)). A replay into another org takes one of what it writes there, ticked in its view or with `--checkpoint-first`, listed as **Before checkpoint replay** (see [Replay in another org](#replay-in-another-org)).

- **What it holds**: each object the run writes, whatever the operation, and each the target's flows that still run create as it writes them, once the mute's plan holds, files included. Every other object of the org stays out: a checkpoint of everything people work in cost 204 objects and 232 requests on a scratch org, for a clone of 26 records.
- **What it costs**: each object is held whole, as every checkpoint holds an object, since a rewind to one holding part of an object would delete the rest as created since. Its cost is that of the target's tables, not of the run's records: 38 records and 68 requests for the twelve objects of a clone on a scratch org, 7,588 records for five tables of a full sandbox. It is said before anything is read: in Simulate and the question on Forge and Sync, in the question on Quick Sync, Seed and Autopilot, in **Preview** on Frozen Dataset, which asks no question of its own, and in `--dry-run` or `--plan-only` on the command line, which take nothing.
- **What it leaves out**: Chatter posts, Knowledge article versions, users, permissions and setup, as every checkpoint does; for a user without View All Data and Modify All Data, each object that user is not proven to hold, named; and what an Apex trigger, whose code is not read, or a flow SandForge could not read creates outside it. A rewind leaves all of these as they are.
- **When it is taken**: after the run's question is answered, and before the mute's permission sets are assigned and the first write. A retry or a resume takes none, and names the checkpoint of the run it takes up. It is a take like any other: refused while a take, a rewind or an undo of the org is under way, while another SandForge run writes to it, past the take's limit, past the day's API requests, or when the disk has not the room. Refused, or stopped as it is taken, it refuses the run: nothing is written, and the run says what refused it. A user who holds none of the objects the run writes is refused too.
- **For how long**: 7 days unless `sandforge.checkpoint.beforeRunKeepDays` (0 keeps it until it is deleted, up to 3,650) or `--checkpoint-keep-days` says otherwise, in the store every checkpoint is kept in, unencrypted and readable by you alone. The list marks it, **Before Forge run**, **Before Sync run**, **Before Seed run**, **Before Autopilot run**, **Before Frozen Dataset load** or **Before checkpoint replay**.
- **A run that wrote nothing deletes it**, and says so: there is nothing for it to take back, and it holds the target's values unencrypted. "Wrote" means sent for Sync and Seed, whose run keeps its checkpoint though the target refused every record, as a Bulk API job stopped may have written; and taken by the target for the clone and Autopilot, whose run deletes it when the target refused them all, and keeps it when a call lost its answer, as the target may hold its records. A Frozen load keeps it once it wrote a record, or when it failed without saying what it wrote.
- **Its rewind may ask for more than its command says**: from the command line, the run prints the `rewind` command that returns the org to it, and says beside it what would refuse that command as printed. A run that makes a case under a contact it makes too is one: the rewind deletes the case before the contact, and Undo could not bring the case back, so it is refused without `--accept-no-undo`. A sandbox marked **Staging** is another: with `--yes`, it is refused without `--accept-staging`. The line names the objects, the flag and what the flag accepts, and the command never holds the flag; with `--json`, `checkpoint.undoCannot` and `checkpoint.staging` say the same.
- **A rewind to it is not a removal**: removing a run takes back what the run wrote, and nothing else. Rewinding to before it returns the objects the checkpoint holds to how they were at its take: what anyone, and the target's automation, did there since goes too. An Autopilot run has no removal, and this is its way back. What a removal kept, a rewind to the run's checkpoint takes back.

## The list

The page lists the checkpoints of the org it shows, newest first, read from this machine: it never contacts the org. Each row says when it was taken, how many records it holds and until when it is kept, with **Rewind…**, **Keep until I delete it** and **More**, which opens **Rename**, **Replay into an org…**, **Export…**, **Stop comparing fields…** and **Delete**; a checkpoint that no longer rewinds its org shows in the place of **Rewind…** **Replay into \<org\>, refreshed…** -- of the org before a sandbox refresh, the replay goes back into that sandbox as a rule -- or **Replay into an org…**, and its **More** opens **Rename**, **Export…** and **Delete**; one that can only be deleted shows **Delete** alone; **Import…**, beside **Take a checkpoint**, keeps here a checkpoint a teammate exported: [To another machine, and from one](#to-another-machine-and-from-one). Its lines say, where they apply:

- A chip, **Before Forge run** or the like, on a checkpoint a run took first: [Before a run](#before-a-run).
- Taken with View All and Modify All per object, for a checkpoint whose user had no View All Data and Modify All Data: it holds only the objects that user saw whole.
- Expires in 2 days, three days before its date, which the row's one **Keep**, **Keep until I delete it**, keeps it past. Unticking it gives a checkpoint 30 days from then.
- The date before which deleted records can no longer come back with their Id, once the checkpoint is more than 15 days old: the recycle bin keeps them 15 days, less if it fills, and a rewind makes them again, with new Ids, once you accept it. The rest of a rewind is not bound to that date: it works for as long as the checkpoint is kept.
- Rewound on a date, and until when it can be undone, on the checkpoint of the org's last rewind, with **Undo this rewind**.
- Why it no longer rewinds its org, for a checkpoint of the org before a sandbox refresh -- a refreshed sandbox is another org, with another Organization Id -- and for one of a scratch org that has expired: a checkpoint returns its own org to a moment and no other. Both still replay in another org, the sandbox that org became among them, their records created there again with new Ids: **Replay into \<org\>, refreshed…** or **Replay into an org…**, **Keep until I delete it** -- which keeps it past its 30 days for a later replay -- **Export…** and **Delete** stay offered ([Replay in another org](#replay-in-another-org)). One whose take failed or never ended, and one whose file cannot be read, can only be deleted.
- The replays of it still in place, each org and the records it still holds there: deleting the checkpoint leaves them, and each is still removed without it.
- The day its scratch org expires, three days before it: its checkpoints then rewind nothing, whatever **Keep** says, and still replay in another org.

**Delete** asks first: it deletes the checkpoint from this machine, the org can no longer be rewound to it, and, when its rewind can still be undone, that rewind can no longer be. The org is not touched, and neither is what its replays created in other orgs, which the confirmation names. Home shows the selected org's last checkpoint, with **Rewind…**, or offers to take one before the next test session, and a checkpoint that expires within three days, with **Keep**; for a sandbox refreshed since, the last checkpoint of the org before its refresh, with **Replay…**, which opens its replay into that sandbox; nothing for a production org.

## The preview

**Rewind…**, on a row or on Home, reads what changed in the org since the checkpoint, and writes nothing.

- **Three numbers**: **to delete**, the records added since -- created since, or brought back from the recycle bin since, which go back to it -- with what comes back with a parent and goes again; **to restore values**, the records changed since; **to undelete**, the records deleted since. When the recycle bin no longer gives some back, a fourth: **to make again**, which come back with new Ids.
- **Last changed by**, with how many records each person last changed, and **People working in the org in the last hour**. When the user SandForge connects as is among them, it says that testers who sign in as that user cannot be told apart from the rewind: ask them to stop first. When the rewind has values to restore, it also says how close to its own writes a change by someone else is still kept.
- **What a rewind does, object by object**: Delete, Give back, Bring back, Make again when it makes any, and Cannot be rewound per object -- what the rewind itself cannot take back, detailed under **What a rewind cannot undo**; what undoing the rewind could not is said apart --, then the details: the field values to restore; the lookups a deletion since cleared, which are given back; the records deleted while the checkpoint was taken, which come back with the values they had then; the records that come back with their parent record; the records the checkpoint does not hold that took records of it along when they were deleted since, which come back for a moment to bring those back, then go back to the recycle bin with what came back with them; the records touched since that hold their checkpoint values, with nothing to restore; and the records the checkpoint does not hold although they are dated before it, a load with back-dated creation dates say, which are left as they are -- a rewind deletes nothing it cannot prove was created since. Last, the objects nothing changed in, whose fields the preview did not check for changes: no record of them was created, changed, deleted or brought back since, so a rewind writes nothing there. An object that could not be read is named, and a rewind leaves it as it is: it is never taken for unchanged.
- **One object, or a few**: the table's **Rewind** column, every object ticked to begin with, limits the rewind to the objects ticked. An object unticked says **Not rewound**, and its numbers become what the rewind of the others does to it: nothing; records made since that come back with a record it brings back, deleted again -- leaving them would make a state that never existed; or records made since under a record it deletes, which go to the recycle bin with it and come back with it on Undo, as a contact's relations go with the contact -- each said under the table, and **The objects not ticked are left as they are** then says _but for the records said below_. Once the ticks settle, the page asks the extension for the plan of the objects ticked, the rewind's own, made on this machine from the preview's reads without reading the org again; the numbers, the boxes and the typed confirmation are then that plan's -- right under the numbers, how many records it keeps of what it would delete for records made since outside the objects ticked that hang from them, or from what they hold, and the box that deletes them with those records, until it is ticked --, under **Limited to \<objects\>**: what it leaves of the objects ticked, by why -- records that come back only with a parent it leaves deleted, or whose lookup names a record it leaves deleted, which Salesforce refuses, that lookup left and the rest written; values that records of an object not ticked, made since, hold in place; a record that records of an object not ticked, made since, hang from, kept unless **Allow deletions that cascade to child records of the objects not ticked** is ticked; a record that records it leaves as they are hang from, kept, whether its delete would take them along or Salesforce refuses it while they are there, as an account that still has a case; a contact's relation to its own account, the one Salesforce writes with a contact made since, kept with the contact it leaves, as Salesforce deletes that relation only with its contact -- and, for each object those need, how many records need it, with **Add \<object\>**, which ticks it. A dependency is proposed, never added. What Undo could not bring back is the plan's too: a record deleted on its own, its parent not ticked, asks for its box. A record of an object not ticked that looks up a record the rewind deletes has that lookup emptied by Salesforce, and is dated that second. **Rewind \<org\>…** waits for the plan of what is ticked, saying so under it, and the typed confirmation names the objects -- **Rewind Contact and Case of \<org\> to “Before UAT”?** -- and says what it does to the other objects: nothing, or the records of them it deletes, deleted again or going with a record it deletes. The estimate, the emails counted and a refusal the preview names stay those of a rewind of every object, as the preview read the org for one; the automation listed, and its box, are those of the steps the plan writes. Ticked again, every object is rewound, as without the column.
- **What a rewind cannot undo**: the records deleted since that the recycle bin no longer holds, or keeps for good, and that the rewind cannot make again either -- a file, whose body the checkpoint does not hold, and a record deleted while the checkpoint was taken, whose values it does not hold; the files given a new version since, which keep it: Salesforce deletes no version and won't make an older one the latest again, so the content each had is still in its version history, and its title is given back; the leads converted since, which Salesforce cannot unconvert, left converted and never given back; the contracts activated since, which Salesforce will not set back to Draft, left activated and never given back; the records deleted since with a record created since that Salesforce does not undelete on its own, which their delete took along: Salesforce brings them back with that record only; the records deleted since with their parent, a record of an object the checkpoint does not hold: Salesforce brings them back with that parent only, and a checkpoint that holds its object brings them back; read by a user without View All Data and Modify All Data, the records another user deleted since, left in the recycle bin and never made again, as Salesforce brings back someone else's deletion for a user with Modify All Data alone, and the records of an object held through what it hangs from that are neither in the org nor in what the recycle bin shows the user, out of reach, never made again: what others deleted of it may be there out of sight; unless the fields masked since are given back, the records deleted before a DataOps masking of fields of their object ended, with what their delete took along or what took them along, left in the recycle bin and never made again: a masking reads live records alone, and brought back, they would hold the values it never read; of an object something changed in since -- the preview checks the fields of those alone, and of an object that lost records it makes again -- the fields deleted since, to restore from Deleted Fields within 15 days before rewinding again; the fields field-level security hides from the user since, which the describe and every query leave out as they do a deleted field, View All Data and Modify All Data notwithstanding: give the user read and edit access, then rewind again -- a standard field, which no one deletes, is always said hidden, and of a custom field the Tooling API's `FieldDefinition` tells, which still lists a hidden field and no longer a deleted one; one whose read of it the org refuses is said as either, with both remedies; none of them is read, compared or written; the fields added since, whose values stay; the fields whose type changed, tried field by field; the values the org computes or keeps itself; what already left the org; metadata.
- **What undoing this rewind could not bring back**, each reason in its own sentence: the records this rewind deletes in an object Salesforce undeletes only with its parent record, when that parent stays -- a product added since to an opportunity that existed at the checkpoint; and the records it deletes before a record they point at, which the rewind deletes next: Salesforce cannot bring them back after that. A case created since under an account created since is one: the case's account lookup forbids deleting an account that still has cases, as a scratch org showed, so the rewind deletes the case first, alone, and Salesforce cannot bring it back once the account is deleted after it. An entitlement created since under such an account is another, though the account's describe says its delete takes the entitlement along: Salesforce refused to delete an account while an entitlement named it. So is a record made while the checkpoint was taken, or brought back since, under a record the rewind deletes. So is a record that points at one the rewind deletes after it, through a lookup that forbids deleting that record first: after a clone that made its own price book and products, the opportunity, its quote, its orders and all their lines go to the recycle bin before the price book and the products, and Salesforce keeps them there for good, whichever order Undo brings the rest back in. The rewind is refused unless **Allow deletions that Undo of this rewind cannot bring back** is ticked, and so is `--accept-no-undo` on the command line. A record created since under a record the rewind deletes too, through a relationship whose delete takes it along, is not sent on its own: it goes with its parent, and Undo brings it back with it. Deleted on its own first, it would stay in the recycle bin for good once its parent was deleted after it. A contact's relation to its own account -- the one the platform writes with each contact, which Salesforce deletes only with the contact -- is never among what Undo could not bring back: a rewind that keeps a contact made since, for what hangs from it outside the checkpoint, keeps that relation with it, and says so. The relation of a contact to another account is another matter, and is counted here in two cases. Salesforce refuses to delete an account while one of its contacts is related to another one, so the rewind deletes that relation first, on its own. And when the contact and that other account both go, Salesforce brings the relation back in no order, whichever of the two went or comes back first: a scratch org gave back none of five. The rewind deletes it first too, and asks before. Only the relation of a contact the rewind deletes on its own, to an account that stays, goes with the contact and comes back with it. A checkpoint that holds the accounts and not their contacts, or not their relations, says the same: the preview then reads them from the org. Nor is a contact's relation to its own account ever sent on its own: one someone changes as the rewind reads the org, which no longer goes with its contact, is kept, and the contact with it, named as changed during the rewind -- the user SandForge connects as too. One brought back from the recycle bin with its contact since the checkpoint, older than it, goes with its contact as one made since does, and Undo brings both back.
- **Made again, with new Ids**: the records deleted since that the recycle bin no longer gives back -- emptied from it, or kept there for good: one deleted on its own, then a record it hangs from or points at deleted after it, as a case then its account -- whose values the checkpoint holds. The rewind makes them again from the checkpoint, and every lookup the checkpoint holds that named one names its new Id. Anything outside Salesforce that names their old Ids -- an integration, a link, a report filter -- no longer finds them. The rewind is refused unless **Recreate, with new Ids, records already emptied from the Recycle Bin** is ticked, and so is `--accept-recreate` on the command line. Salesforce still lists a record emptied from the recycle bin as deleted, for minutes to hours: on a scratch org, five records emptied from it were still read there half an hour later, and no longer a day later, and no read tells such a record from one still in the bin -- a read by its Id answers the same for both. The preview counts it to bring back, and only the undelete's answer, that it is not in the recycle bin, tells it. The checkpoint keeps that answer: a later preview counts the record to make again, or, a file, among what a rewind cannot undo, gone for good, and never asks it back. So whenever the rewind brings records back, the preview offers the same box, under **If the recycle bin no longer holds them**, and `--accept-recreate` on the command line: ticked, a record Salesforce answers is no longer in the bin is made again in the same rewind, with the records that were to come back with it, as if the preview had counted them; unticked, it is left and named. That box holds the rewind only for the records the preview counts to make again.
- **Of them, with a made-up value, or refused by Salesforce**: a record made again goes without the fields the rewind sets aside, and Salesforce makes no contact without a last name, nor an account without a name. The preview counts apart, object by object, the records this holds up. Where DataOps masked the required field since the checkpoint, the rewind writes a value made up from the record's Id -- `fake_` and eight characters, 1 January 1970 in a date --, never from what the checkpoint holds: the org stays masked, the contacts of an account made again have their account, and Undo deletes the record like any other. With **Give back the values from before the masking, unmasking the org**, `--accept-unmask` on the command line, it writes what the checkpoint holds. Nothing is made up in a number, whose totals it would falsify, in a picklist or in a lookup, nor in a field you only chose not to compare: Salesforce refuses those records, and the preview says so with what has them made, that same box, or the field unticked in **Stop comparing fields…**. In `--json`, `toRecreateRequired` of each object of `diff` says both (`madeUp`, `refused`), and the result names the fields made up (`madeUp`).
- **Also deleted with them, outside the checkpoint**: records of objects the checkpoint does not hold, created under records the rewind deletes, which their delete takes along. A checkpoint of everything people work in deletes them with the records they hang from; one of the objects you picked deletes them only when **Allow deletions that cascade to child records of objects outside the checkpoint** is ticked, and otherwise keeps the records they hang from, named once the rewind is through. A file the rewind deletes that is attached outside the checkpoint too -- to a library, a group or a record of another object -- is said here as well, since deleting it removes it from there: unticked, in a checkpoint of the objects you picked, it stays, removed only from the checkpoint's records.
- **Also deleted with them, written by Salesforce itself**: what the org wrote on its own about records the rewind deletes, which goes with them and has no box to tick -- a rewind of the objects you picked takes it too, without `--accept-outside`. Three things are told so: the feed posts of a record's creation, and of a change to a field its feed follows, as long as no one commented or liked them; the items in which the org's duplicate rules reported the records; and the duplicate record sets of those items. A post someone wrote, a post of a case's status change, which may hold words, and any post commented or liked count as records outside the checkpoint, above. So does every post when the org will not say which were commented or liked. When the rewind keeps a record for something else that hangs from it, what Salesforce wrote about it stays with it. A duplicate record set made since the checkpoint goes when its rules reported records the rewind deletes, beside one other record at most: no checkpoint holds the sets, and once those records go such a set reports nothing. The rewind deletes it, with its items, before them -- those records deleted themselves or going with a parent it deletes --, and only a set its preview named. A set that still reports two other records alike stays, unnamed. One its preview named that the rewind left is named once it is through, with why; one whose records the rewind keeps stays with them, and is not among what the rewind sets out to delete. Salesforce brings a deleted duplicate record set back without its items, in whatever order it and its records go and come back: the line and the rewind's confirmation say an undo brings it back without them, and the undo, which brings it back empty, names it rather than say the org is back as it was.
- **Also deleted with them, out of sight**, for a user without View All Data and Modify All Data: for each object of records to delete, the objects whose records their delete takes along that the user is not proven to see -- tasks and events always, which have no View All -- and that no read counts, a private task of another user under an account created since, say. The rewind is refused unless **Allow deletions that cascade to records the connected user may not see (no View All Data or Modify All Data)** is ticked, as `--accept-unseen` accepts it on the command line, and its typed confirmation says it deletes those too, uncounted. Such a preview says first that it read each object with View All and Modify All on it, and that a rewind leaves what another user deleted since in the recycle bin; an object the user no longer holds whole is among the objects it could not read, named with the user, and the rewind leaves it as it is.
- **Files and their links**, for a checkpoint that holds files: the files themselves are in the table, as `ContentDocument` -- added since and attached to a record of the checkpoint, deleted; deleted since, brought back with their links; their title and sharing settings given back -- and under it what the rewind does to the links between its files and its records, compared by the file and the record each ties: a link added since between a file and a record that both stay is removed, and the file stays; one removed since is put back, under a new Id, as Salesforce keeps no removed link in the recycle bin; one whose sharing changed gets it back -- who sees the file from the record, and with what access -- but for the access of a link to an account, which Salesforce does not let change. A file added since that no record of the checkpoint links to -- a user's own, a library's -- is kept, and counted; one deleted since is left in the recycle bin. Then the file storage the files it brings back take again -- a file in the recycle bin takes none, and its undelete counts it again -- against what the org has left, and what Undo would take again of the files the rewind deletes. Without Query All Files, it says that other users' files no record of the checkpoint is attached to are not seen, nor counted.
- **Not compared (you chose)**: the fields **Stop comparing fields…** set aside, neither compared nor written back: a record made again goes without them, and the result names those the checkpoint held a value of. An opportunity or quote product whose **UnitPrice** is set aside is made again with its total price, which Salesforce works the unit price out from: it takes no product without a price.
- **Masked since this checkpoint**: the fields a DataOps masking on this machine wrote over after the checkpoint began to be read -- in the panel, with `sandforge dataops`, or through an environment's mask resource. The checkpoint holds the values from before, and a rewind that gave them back would unmask the org, the real values going into field history again: they are set aside as the fields you chose are, neither compared nor written back, and named. Only the fields such a value would be written back in: the preview reads the masked fields of the records that moved since the checkpoint, and names a field when one of them holds another value than the checkpoint's and may have been masked, or when a record of the object was deleted before the masking ended or is gone for good. A field every record holds as the checkpoint does -- the masking's backup put back, by hand say -- is compared like any other, without a question, and so is a change someone made before the masking began in a record its filter left out: the rewind gives that one back. What cannot be told -- a masking kept by a version before 1.94, which noted no beginning, a clock of this machine more than five minutes from the org's, a read the org refused -- is asked about. The rewind sets aside what its preview named, and nothing more: a record someone changes after the preview, in a masked field the preview compared, is left as they made it and named under **Changed since the preview**. A masking that ended after the preview was read refuses the rewind before it writes anything (`REWIND_PREDATES_ERASURE`), unless every record already holds the checkpoint's values again: preview again. In an org with person accounts, a field masked on the contacts is set aside on the accounts too, under the name a person account holds it by: `Contact.Email` and `Account.PersonEmail`, `Contact.Nickname__c` and `Account.Nickname__pc` are one value, and an undo reads them the same way. The phone and the fax, which have one name on every account, then stay as they are on business accounts too, until the box is ticked. A record of such an object deleted before the last masking of that object ended -- by its stamp in the recycle bin, five minutes allowed for this machine's clock against the org's -- holds there the values the masking never read: the rewind leaves it in the recycle bin, with what its delete took along and the record whose delete took it along, named under what it cannot undo. **Give back the values from before the masking, unmasking the org** reads the preview again with them compared, and the rewind then gives them back and brings those records back; `--accept-unmask` on the command line. The box answers for the list it was ticked under: a masking that ended after that preview was read refuses the rewind before it writes anything (`REWIND_PREDATES_ERASURE`), and **Rewind again** shows the new list; one that ended before the read the box asks for leaves every field masked and the box unticked, under the new list. The box of an erasure, and those of an undo and of a replay, are held to their list the same way. The price of an opportunity or quote product whose **UnitPrice** you stopped comparing is named apart (`maskedSince.madeAgain` in `--json`): a rewind writes it only on a product it makes again, without the box, Salesforce refuses that product for want of a price; with it, a product still in the org keeps the price it has. A field **Stop comparing fields…** set aside is named apart too when it was masked since (`maskedSince.notCompared`): a record still in the org keeps the value it has and one made again goes without it, with the box or without, while a record deleted before the masking stays in the recycle bin as those above, and comes back with the box only, with the value it was deleted with. To have such a field written on a record made again, untick it in **Stop comparing fields…**, then rewind with the box ticked: the result says so. Each list says when the last masking of its own fields ended; `--json` gives it for each field (`maskedSince.maskedAt`), `at` being the last of all. A masking of the panel that had stopped part way is told of each record given back, by this page or by a pipeline's Rewind step: one in slices masks them again when it is resumed, one of whole objects that had handled them starts over, and a notification says which. So is one whose window closed or crashed as it masked: its fields are named and set aside like the others, but for one an earlier version of SandForge left so, which kept no word of them. It has no end this machine knows of, so a record deleted since it began stays in the recycle bin, until the masking is resumed to its end, run again over every record, given up or put back whole. **Undo the rewind** tells it the same way. On the command line, `checkpoint rewind`, `checkpoint undo` and the Rewind step of `sandforge pipeline` tell the maskings `sandforge dataops` left stopped in its store, and say which mask these records again (`maskingsTold` in `--json`). Neither side reaches the other's: [what each tells](dataops.md#told-of-what-comes-back).
- **Erased since this checkpoint**: the objects a DataOps subject erasure on this machine wrote to after the checkpoint began to be read. The checkpoint still holds the person's records, and a rewind would bring them back from the recycle bin, make them again or give them their values back: it is refused (`REWIND_PREDATES_ERASURE`) until **Bring back the people erased since** is ticked, as `--accept-erased` accepts it on the command line. A pipeline's Rewind step has no such setting, and is refused. Each masking and erasure keeps, before it writes and as it ends, its date and the `Object.Field` or objects it wrote, never a value nor an Id, in `data-changes.ndjson` beside the org's checkpoints: one killed on its way is known too. A line of that file cut short, by a machine that went down as it was written, is left out, and SandForge's log in the editor says so. One run from another machine is not known here, as that machine's checkpoints are not. A masking its own restore proved it put back whole no longer counts (see [Restore](dataops.md#restore)). A DataOps restore of a backup kept before an erasure is refused the same way (`RESTORE_PREDATES_ERASURE`, **Bring back the people erased since**, `--accept-erased`).
- **What the org runs as the rewind writes**: the flows, Apex triggers, processes and workflow rules that run as it brings records back, gives them their values back and deletes them, `after undelete` triggers included. A record that goes to the recycle bin with the record it hangs from runs nothing of its own -- neither the trigger nor the flow of a task deleted with its contact, nor of a contact deleted with its account, though each refused a delete of its own --: what runs on the delete of its object is not asked for it, by a rewind or by an undo. When any runs, or the org would not say, the rewind is refused unless **Run even if triggers, flows or workflow rules fire on the records it writes** is ticked. Under it, the emails they send, per daily limit -- single emails, workflow emails -- about how many and by what, against what the org has left of each today; a Developer Edition, which sends 15 single emails a day, counts its email alerts among them. What sends emails and could not be read -- a flow, process or rule whose definition the org refused or the read left past its bound, one a managed package hides -- is named as not counted, even when nothing else sends, and the box covers it: a rewind is never refused for it, which would refuse every rewind of an org whose package runs a flow on an object the checkpoint holds.
- **Whether the org delivers those emails**: when what still runs as the rewind writes may send one, the preview reads it, with one line of anonymous Apex that sends nothing. On All email, or when the org would not say, it names what may send and where the emails go -- the addresses the records hold, the records' owners and the addresses an alert names: a rewind writes back the org's own values, never put under `.invalid` -- and **Rewind \<org\>…** waits for a box of its own, **Let \<org\> send these emails**. **Run even if triggers, flows or workflow rules fire on the records it writes** never stands for it, and past the day's limit, below, nothing lifts the refusal. On System email only or No access, the preview says nothing goes out, and nothing is asked; muted, what tests a bypass sends nothing, and the preview says that too. An automation that could not be read leaves what it may send unread, and asks. Each rewind's audit entry says what the org answered, and that the emails were accepted.
- **The cost**: about how long the rewind takes, and how many API requests of the ones the org has left today. Then: before it writes, Rewind keeps what it changes, so you can undo it for 15 days, or until the checkpoint expires when that comes first, and what it deletes comes back with the undo while the recycle bin holds it: 15 days, less if it fills.

Three refusals no box lifts: a SandForge run writing to the org, more API requests than the org has left today, and more emails than it has left today of a daily limit -- past them, Salesforce refuses each record whose flow fails in the save, and the org's own emails stop for the rest of the day: turn off what sends them, or give the user a bypass that keeps it quiet; the preview says them, and **Rewind \<org\>…** stays off. The box that mutes counts for the last of them: ticked or unticked, the org is read again, what the preview said stays up and **Rewind \<org\>…** waits for the answer, which counts only the emails of what still runs. So it does when the files a rewind brings back from the recycle bin would take more file storage than the org has left, both sizes said: free file storage, then rewind again. A checkpoint taken before SandForge 1.70 holds no files, and the panel's preview says so: a rewind to it leaves the files attached since as they are, as 1.69 did. When nothing differs, the preview reads that the org is as it was at the checkpoint among the objects and fields it holds: nothing to rewind.

While **Rewind \<org\>…** is off, a line under it says why: each box still to tick, each a link that takes the keyboard to its box, a refusal no box lifts, the org being read again or a read that failed, or the plan of the objects ticked still being read.

## Rewinding

**Rewind \<org\>…** asks for the org's alias, or, for an org that has none, its name or Organization Id, typed, under what the rewind does: it deletes the records added since, gives the records changed since their values from then back, brings back the records deleted since from the recycle bin and puts the links between files and records back as they were, whoever made these changes. The rewind then reads the org again and acts on what you confirmed that still differs. What changed after the preview is left as it is and listed under **Changed since the preview**: rewind again to take it. So is a record you confirmed that changed once more, or that someone brought back from the recycle bin, before the rewind read the org again, whoever did it: it is no longer as the preview showed it. A busy org never makes it loop, and it never does more than you confirmed.

A sandbox marked **Staging** in its **Edit** dialog on Organizations, which may hold real data, asks once more, Production Guard's own question: before a rewind that deletes anything there, or writes to more than 10,000 records. It names how many records go to the recycle bin and their objects, and comes after the alias is typed and before the org is read; answered no, nothing is written (`GUARD_DECLINED`), and the audit trail holds the answer. The command line, which has no such window, says it in the question it asks, and with `--yes` refuses until `--accept-staging` answers it. It knows the mark by a file the extension keeps beside the org's checkpoints, `staging.json`, which says no more than that and since when, and by the checkpoint itself when it was taken on the page: on a machine that never opened the editor, with a checkpoint the command line took, nothing says the sandbox is marked, and nothing asks.

Just before its first write, it asks the org once more what changed since it read it: a row for each object of the checkpoint, five objects a request, then the records of those that moved. No record changed, created, deleted or brought back since is written to or deleted, one you confirmed included, whoever did it, the user SandForge connects as too: it is left as it is and listed. The second pass, below, takes for the rewind's own nothing that was there before its first write. Of an object the org would not say this of, nothing is rewound: what differs in it is left and listed the same way, and the reason is in SandForge's log, or in the command's warnings. It asks from five minutes before that read, for a save still open as the org was read: Salesforce dates it before the read and shows it only once it ends. One that stayed open longer than five minutes escapes this.

It runs in this order, shown on the page with its progress and **Stop the rewind**, and in Live Operations, whose Cancel stops it too. Before its first write, it notes on this machine what the records it brings back and makes again take of the org's data storage, as an undo notes what it brings back: until it ends, the storage gate of a Seed, Forge or Autopilot run into the same org takes that off what the org says it has left, which Salesforce counts only minutes later.

1. **Bring back** the records deleted since, parents first, with their Ids; the children a parent's delete took along come back with it. A record of the checkpoint that left with a record the checkpoint does not hold -- a contact moved since under an account created since, which was then deleted -- comes back with that record only, so that record comes back for a moment, the record of the checkpoint is given its values back, its own account among them, and the second pass deletes that record again with what came back with it; a record of the checkpoint whose values the org refuses goes back to the recycle bin with it, named in the org's words, rather than keep it in the org. Stopped between the two passes, that record stays in the org until **Rewind again** deletes it. One the recycle bin no longer holds brings nothing back: what it had taken along is named among what still differs. A record Salesforce answers is no longer in the recycle bin -- emptied from it, though it still lists it as deleted, or kept there for good -- is made again in the next step, with the children named as coming back with it, once **Recreate, with new Ids, records already emptied from the Recycle Bin** was ticked; left and named otherwise. One the checkpoint holds no values of is gone for good.
2. **Make again** the records the recycle bin no longer gives back, parents first, 200 an insert, with the checkpoint's values of the fields the user may set on a new record, and new Ids. A record made again names the records made before it by their new Ids; a lookup to one made after it -- an account's parent account -- is filled in once both are made. What Salesforce writes itself with a record made again -- a contact's relation to its account, in an org with Contacts to Multiple Accounts; the role of the contact an opportunity is made with; a person account's contact -- is taken for the checkpoint's: never inserted a second time, given the values the checkpoint holds, and named by what named the one before. Each insert's records are named in the rewind's journal before it goes, and by their new Ids once it answered; from then on the checkpoint knows them by their new Ids, so a later preview never takes them for records created since. A record the org refuses to make is named, in its words.
3. **Give back** the values of the records changed since, 2,000 records at a time, each chunk's current values read just before it is written. Only the fields the checkpoint compares, the org still has and the user may write are read and written, and only those that differ. A record whose update the org refuses for one field is sent again without that field, which keeps its value, and the result counts it. An order that was Draft at the checkpoint gets its status back first, alone.
4. **Delete** the records added since, children first, into the recycle bin; a record created since under one it deletes goes with it, never on its own. What a record deleted by the rewind held in place -- an opportunity's price book and amount, while it had products added since -- is given back once the deletes are through.
5. **Check**: the org is read again. When the first pass wrote anything, a second pass takes what it left, and what the user SandForge connects as or the org's Automated Process created or changed in answer since the first write: automation that set a field again on save, a record that came back with its parent and goes again.

A row of a custom setting comes back only once no live row holds its key: a hierarchy's owner -- the org's default, a profile, a user -- or a list's name. Salesforce refuses to bring back a hierarchy's row over another of the same owner, but brings a list's row back beside another of its name, and the list then holds two. So when a row made since holds the owner or the name of a row to bring back, the first pass deletes the row made since, or gives a row of the checkpoint its own name back, and the second brings the row back, with its Id, as the checkpoint holds it: a preview read then finds nothing to rewind. A row still held then stays in the recycle bin, **Kept on purpose**, beside the row that holds its key. A row made again with a new Id is not held back: Salesforce refuses an insert of a key taken, and the second pass makes it.

In a checkpoint that holds files, the files go with these steps as records of `ContentDocument`: brought back with their links, given their title and sharing settings back, and, added since, deleted 200 a call, never by a Bulk API job, their links with them. A link between a file and a record goes with them too: one removed since is put back once the file and the record it ties are both back -- one to a record made again names its new Id --, one whose sharing changed gets it back, and one added since is removed. The check reads the links again: what the platform did not bring back with a file or a record is put back, and named if it still differs. The page lists these links as a step of their own, before the deletes; the org runs what it runs on a link as it is removed or put back, and the preview lists it.

Leaving the page does not stop the rewind: it goes on in the extension, as Live Operations shows. A window closed while it runs stops it, and leaves its journal: the next rewind to the checkpoint takes it up. A record someone else changes after the rewind began is left as they made it, and named: right before each update, of 200 records at most, the rewind asks the org again who last changed them, and when. A change made between that read and the update, a second or so, is written over: Salesforce takes no condition on an update, and the record then carries the rewind's date alone. Where the org keeps the field history of the field, the result names who made it, under **Maybe written over**, and ends unstable, unless the rewind is stopped part way: it then does not read that history, and its result says so, as does that of the rewind that takes it up. Elsewhere nothing tells it. The undo of a rewind reads again the same way, and leaves what it finds changed; what it writes over in that second, it does not name. Where a change of theirs must not be lost, ask people to stop first. Where testers sign in as the user SandForge connects as, common on a Developer Edition or a scratch org, their changes after the rewind's first write cannot be told from the rewind's own, and are rewound with the rest. Those made before it -- while you read the preview, typed the alias, or the rewind read the org -- are left: under **Changed since the preview** when they came before that read, on a record you confirmed as on any other, and named as changed during the rewind, which then ends unstable, when they came as it read. So is a change of anyone else, though your automation dated the record again since.

**The result**:

- Done: the org is back at the checkpoint; read again, nothing differs among the objects and fields it holds. **Deleted with them, outside the checkpoint** counts, per object, the records it does not hold that went with those the rewind deleted: a checkpoint of accounts alone says so of the contacts made since under an account made since.
- Partial: the org is back at the checkpoint except the records listed, grouped by why:
  - **Kept by your automation**: records your automation set again on save after the second pass, with **Stop comparing these fields…** for a field it sets on every save;
  - **Changed during the rewind by someone else**, by whom, left as they made them;
  - **Changed since the preview**: rewind again to take them;
  - **No longer in the recycle bin**: records Salesforce still lists as deleted but will not bring back -- emptied from the recycle bin, or kept there for good -- left because **Recreate, with new Ids, records already emptied from the Recycle Bin** was not ticked: rewind again with it ticked to make them again, with new Ids;
  - **Refused by \<org\>**, in the org's words: what a validation rule added since refuses, say, or a field the org no longer takes as it was, which kept its value. No validation rule is bypassed: turn it off or fix the data, then rewind again;
  - **Gone for good**: records the preview counted to bring back that Salesforce answered are no longer in the recycle bin, and that could not be made again -- a file, or a record deleted while the checkpoint was taken. A record the preview already named gone for good is not counted here, and does not make a rewind partial: nothing the rewind does reaches it;
  - **Kept on purpose**: records the rewind had to keep, with why: a record created since that records of the checkpoint still depend on, say, the parent of records outside the checkpoint you did not accept to delete, a record Salesforce refuses to delete while one the rewind kept is there, as the account of a case it kept, a lead converted since, which Salesforce cannot unconvert, a contract activated since, which it will not set back to Draft, or a record deleted with one created since that Salesforce does not undelete on its own, or with its parent of an object the checkpoint does not hold, left in the recycle bin. What was to go with a record it had to keep is deleted on its own: the other contacts of that account go;
  - **Brought back without their items**, of an undo: duplicate record sets it brought back empty, their items gone for good -- Salesforce brings a deleted set back without them --, with how many the recycle bin still lists;
  - **Relations gone for good**, of an undo too: the relations between a contact and another account that went with a contact it brought back and that Salesforce kept in the recycle bin, that account deleted as well, since the rewind or by it. The undo reads those relations again before it counts them back, and ends partial, exit 3, when one is missing.
- Unstable: someone kept writing to the org during the rewind; who, and how many records, left as they made them. Rewind again once they have stopped. **Maybe written over** names, by whom, the records someone changed in the second before the rewind wrote them, as their field history tells: open the history of each to see what was changed.
- Stopped part way: the org is between the checkpoint and now. **Rewind again** takes up the same journal, reads the org again and finishes from what still differs; Undo still returns the org to how it was before the rewind. What was accepted when the stopped one began is kept in its journal, for that rewind alone, and is not asked again: its boxes are ticked, and yours to untick, and the preview says so; the command line names each in its preview, and needs none of their flags. It is held for what was accepted then: the records themselves, by their Id, what runs and what sends emails, by name, the maskings and the erasures ended by then. Once the org has more to ask about -- a record made since under one it deletes, a flow activated since, a masking ended since -- the question is asked again. The box that deletes the records outside the checkpoint is always asked, and so are the others once you untick an object on the page. Where it had updated records, it names the objects whose field history it did not read: a change someone made in the second before an update would not be named, and that history shows it.
- Ended before it was through: what it did is listed, and **Rewind again** takes up from what still differs.
- Limited to some objects: the objects ticked alone are compared, and the result says they are back -- done when they match, whatever still differs in the others -- or what still differs among them, a record left for an object not ticked named with the object to rewind with it. Apart, **Not rewound**: how many records of which objects not ticked still differ, left as they are, never counted as partial; or that they match the checkpoint too.

Any result but done, and a done one that left objects not ticked differing, offers **Rewind again**, which reads the org afresh for a new preview, and a rewind that wrote anything offers **Undo this rewind**, saying until when. Under it, per object, what was brought back, made again with new Ids, given back and deleted -- a record created since that went to the recycle bin with the one created since it hangs from, never sent on its own, counted among them, of an object not ticked too, as the relations of the contacts a rewind of contacts alone deletes; the command line says how many went so --, what was refused, the links between files and records it removed, put back and gave their sharing back, and those the org refused, and the API requests the rewind used of the ones left today. A file attached to a record the rewind deleted stays when the checkpoint holds it, or when it is attached to a record outside the checkpoint too, and is named; a link to an account whose access changed keeps it, **Kept on purpose**. Each rewind, and each undo, is recorded in Reports → Audit trail.

## Undo

**Undo this rewind**, on the rewind's result and on the list's line of the org's last rewind, takes that rewind back from its journal: what it deleted comes back from the recycle bin -- what went there with a record it deleted, a contact created since with the account created since it hangs from, comes back with that record, never on its own, and is counted brought back with it; the command line says how many came back so --, what it wrote over gets its values from before back, and what it brought back goes back to the recycle bin -- what came back with a record, a contact with its account or a product with its opportunity, goes with that record, never on its own, so that the record brought back later from the bin brings it back too; one under which someone has hung a record since stays, read below as a removal reads what goes along, and so does the record it came back with. What it made again with new Ids goes to the recycle bin as well, said as deleted again, with what went with it, never as brought back: the checkpoint still knows it by its new Id, and a rewind after the undo brings it back from the bin rather than making it a third time. What the rewind brought back for a moment and deleted again stays in the recycle bin, with what went back there with it; a record of the checkpoint it had taken along goes back to the bin on its own, under the parent the checkpoint gave it, and comes back alone -- Salesforce refuses a lookup to a record in the bin -- and Undo says so. What anyone changed in the org since the rewind stays as it is, and is named; so does what someone else changed while the rewind was still writing, said apart (`kept 2 record(s) changed by someone else while the rewind was still writing`). What a user changed who changed nearly all the rewind wrote, or nearly all of one object as it wrote it, is read as the org's automation and taken back with the rest, and that user is named: [how the two are told apart](../forge-reference.md#remove-what-a-run-created). A change made less than 10 seconds after the rewind's last write, by the user it wrote as, is taken for the rewind's own and undone with it, and nothing says so afterwards: the org dates its records to the second, and its clock is not this machine's. To keep such a change, make another in the same record before undoing; one made later than that stays. A change made in the second before an update of the undo is written over, and nothing names it: ask people to stop first, as the confirmation says. An undo has no option that takes what it keeps, nor one that keeps more: to keep a record so read, change any field of it before undoing.

- Files: a file the rewind deleted comes back from the recycle bin with its links, and one it brought back goes back there; a link it removed is put back, under a new Id -- a link holds no more than its two ends and its sharing, so none is lost --, one it put back is removed, and one it gave its sharing back gets the sharing from before. The files it brings back take file storage again: an undo that would take more than the org has left is refused before it writes, both sizes said.
- Custom settings: Undo sends back to the bin the rows the rewind brought back before it brings back the rows the rewind deleted and gives back those it wrote over, so a row comes back once the row that held its key -- a hierarchy's owner, a list's name -- is gone: no owner is left without its row, and a list never holds two rows of one name. A row the rewind brought back that someone changed since stays, named, and keeps its key: a hierarchy's row of that owner is then refused by Salesforce, and named, and a list's row of that name comes back beside it. The other objects keep their order, what the rewind deleted back first: a record it deleted on its own would otherwise stay in the recycle bin for good once the record it hangs from went back there after it.
- It asks for the org's alias, or, for an org that has none, its name or Organization Id, typed, and lists what it could not bring back. **Undo even though \<org\> runs automation as records are updated, deleted or brought back** is never ticked for you: without it, an org that runs automation as the undo writes refuses it, and says what runs, and what of it sends emails that were not counted, as an undo has no preview to say it. **Undo even though \<org\> delivers every email its automation sends as the undo writes, or would not say whether it does** is the same box as the preview's, unticked at each opening, and the automation's never stands for it. In a sandbox marked **Staging**, Production Guard asks before an undo as it does [before a rewind](#rewinding), and `--accept-staging` answers it on the command line. An undo whose writes would send more emails than the org has left today of a daily limit is refused, as a rewind is, and nothing lifts that.
- **DataOps masked or erased since the rewind**: a record the rewind deleted was in the recycle bin while DataOps ran, out of its reach, and comes back as it was before it; so does what the rewind wrote over in a record the masking left out, and a record outside the checkpoint that went to the recycle bin with one the rewind deleted. When a masking on this machine ended after the rewind began and wrote over fields the undo brings back values of, or a subject erasure ended after it, the box that confirms the undo names the fields, or the objects, and when, and the undo is refused (`REWIND_PREDATES_ERASURE`) until it is accepted: **Give back the values from before the masking, unmasking the org** and **Bring back the people erased since**, unticked at each opening, as `--accept-unmask` and `--accept-erased` accept them on the command line. The refusal comes before the undo writes anything. An undo leaves no field out: accept it, or do without the undo. Of records outside the checkpoint, the rewind names in its journal the objects it saw hang from what it deletes, and the undo counts the fields masked of those. What hung from those records in turn, which the journal does not name, and any object outside the checkpoint after a rewind made before SandForge 1.94, the undo asks the recycle bin about before it writes, one record per object masked: a task that went there with its contact is counted, and an object of which it holds none from the rewind is not asked about. Until then, the box and the list, which ask nothing of the org, say the undo **may** bring those back; so does the undo itself, of an object the org would not answer for or your user could not see. It says **may** of an erasure too, the recycle bin not having been read. A masking its own restore proved it put back whole no longer counts, nor does one this rewind brought back itself, its checkpoint read while that masking held; and an undo that only sends back to the recycle bin what the rewind brought back asks nothing. Once an undo took back all its rewind did and read each value again, the maskings that rewind had brought back are no longer named by the previews after it, but for the fields a DataOps restore or the removal of a Sync run wrote back too since, from values kept while the masking held: those stay named, and the undo itself asks about them; an undo that left something, that was stopped, or that could not read its values again leaves them named.
- It is offered for the last rewind of an org, for 15 days after it, until it is undone: what the rewind deleted comes back while the recycle bin holds it, less long if the bin fills. A rewind that wrote nothing, or was stopped before it sent anything, leaves it to the rewind before it. Deleting the checkpoint, or its expiry, deletes the undo with it: when the checkpoint expires before those 15 days end, the date shown is its expiry, and **Keep until I delete it** gives the undo its 15 days back.
- A stopped undo is offered again, and takes up what it left. So is one Salesforce refused part of, for a validation rule say: once what refused it is lifted, Undo again takes back the rest. What anyone changed since the rewind, or someone else while it was still writing, is theirs, and does not keep it offered. Once an undo has gone through, the checkpoint's next rewind starts a journal of its own.
- An encrypted field that the user of the undo reads masked, without View Encrypted Data, is given its value back and cannot be read again: a note says how many records were written, not read back, with the fields. The undo is not partial for it, and names nobody as having changed them.
- What Undo cannot bring back: the records a rewind deleted in an object Salesforce undeletes only with its parent, when that parent stayed, and those it deleted before a record they point at, which it deleted next -- the rewind needed both accepted, and its result says each with its reason -- the records the recycle bin no longer holds when Undo runs, and a record Salesforce still lists as deleted but will not bring back, emptied from the bin or kept there for good, which Undo names in those words, with the org's own answer, that it is not in the recycle bin, quoted after them. A record the org answers is not in the recycle bin because it came back with a record it hangs from, brought back after it, is counted back, never refused.

## Rewound runs in the histories

A rewind takes back what Seed, Sync and Forge runs wrote since the checkpoint, and their histories say so on each run it took back: **History** on the Seed page, the History tab of Sync, in a word in the table and in full in the run's detail, and **History** and **Older runs** on the Forge page. CSV imports and clones from another org are seeds, and marked as seeds are. An Autopilot run and a Frozen load keep no history a mark can stay on: Autopilot's result and the **Remove the last load** card carry it for as long as the page keeps them. DataOps runs are not marked.

- **Rewound on \<date\> to “\<checkpoint\>”**: the run wrote between the end of the take and the start of the rewind, and the rewind took back what it wrote. Its removal then finds what it created already gone -- in the recycle bin, counted as already gone -- and leaves what the rewind gave back its values, which the org dates after the run, as changed since.
- **A rewind to the checkpoint a run took first** marks that run rewound whole, not in part, though it began within two minutes of the take: its writes began once the take had ended.
- **Rewound in part**: the run wrote as the checkpoint was taken or as the rewind ran. What the take read of it, the checkpoint holds and the rewind kept; what it wrote after the rewind began reading, the rewind may not have read. The run's removal preview counts what is left of it.
- **A rewind to “\<checkpoint\>” stopped part way**: the rewind was stopped before it was through, and took back what it reached.
- The mark adds that **the rewind left some records** when some still differed at its end -- a rewind that ended unstable only for a change it may have written over left none --, that it was **undone** on a date, when an Undo brought the records back, and the objects the run wrote that the checkpoint did not hold: **Not rewound: \<objects\>, outside the checkpoint**. A run that wrote only objects the checkpoint did not hold carries no mark, and neither does a run that ended before the take began: the checkpoint holds its records.
- Of several rewinds of the org that cover a run, the mark names the oldest that went through and was not undone, which took the run's writes back: a later one found them gone.
- **Its records came back with the undo of \<date\>, after its removal**: the run's removal found what it created gone -- the rewind had deleted it -- and an Undo of that rewind brought it back since. The run said nothing was left to remove, and a removal was refused as made already, the records back in the org. Its history now offers **Remove again**: a removal of every record the run created, not only of what its removals left, each read before it is deleted as any removal reads them, and the Production Guard asked as for any removal. The Undo dated each record anew, as its user, so they read as changed since the run and stay unless you tick the confirmation's box for the records changed since; the confirmation says so before you type the org's name. A record the run's own removal had deleted is in the recycle bin, and counted as already gone. It is offered when the Undo ended after the run's last removal and the rewind ended before that removal, two minutes either side: a removal made before the rewind deleted the records itself, and the Undo of a rewind that found them gone brought none back. Once it ran, what it kept is what is left, offered as any removal's leftovers are.
- **Told by dates, never by records**: the mark compares the run's start and end with the checkpoint's take and the rewind's, two minutes either side of each -- a run that close to one reads as rewound in part -- and the dates of the rewind, on the org's clock, are put on your machine's by how far apart the two clocks were at the rewind's last reading of the org's. No record id is compared, so a rewind from the command line marks the panel's runs as one from the panel does; the exact count of a run's records a rewind took is its removal's preview to give.
- **Where it is kept**: each rewind that wrote, as it ends -- gone through, stopped part way or ended before it was through; one a failed call to the org cut short, once the next rewind of its checkpoint takes it up -- and each Undo that went through adds a line to `rewinds.ndjson`, in the org's folder of the store beside its checkpoints, readable by you alone: the checkpoint's name, times and objects, the rewind's times, how it ended and how many records it deleted, gave back, brought back and made again, never a record's id or value. It outlives the checkpoint and the journal, and keeps the last 200 rewinds and undos once it passes 400. A rewind or an Undo it could not be written for says so in a note of its result, and went through all the same; a line it cannot read is left out, and named in the log. A rewind made with another store -- a CI step's `SANDFORGE_JOURNAL_DIR`, another machine -- is not in this one, and marks nothing here.

## What a rewind leaves as it is

- **Metadata.** Fields, flows, validation rules, layouts, record types and permissions are not rewound. Compare Org covers metadata.
- **Users and setup.** Users, profiles, permission set assignments, groups, queues and custom metadata are out of scope, and custom settings unless the checkpoint keeps them. A user created since stays: Salesforce does not delete users. A custom setting's row for a user or a profile created since is deleted, as any row added since.
- **What has left the org.** Emails, text messages, notifications, outbound messages, callouts, platform events and data other systems pulled stay sent. What a rewind's or an undo's writes would send is counted first, per daily limit, and an act past what the org has left today is refused: a Developer Edition sends 15 single emails a day, its email alerts among them. What an Apex trigger sends is not read; what a flow, process or rule whose definition could not be read sends is not counted, and the preview, and a refusal of the automation, name it.
- **The audit trail.** Field history, the Setup Audit Trail, login history, Chatter posts and tracked changes, the created and last modified dates and the auto-number counters keep the trace of the session and of the rewind: the last modified dates show the rewind, and new records never reuse the numbers of deleted ones.
- **The content of files.** A checkpoint holds the files attached to its records, their links and classic attachments, never their content: a file given a new version since keeps it, the content it had staying in its version history, and the content of a classic attachment replaced since stays; an enhanced note edited since keeps its new text, a new version of its file. A file purged from the recycle bin cannot come back. A file attached to no record of the checkpoint -- a user's own, a library's -- is left, and counted. A post that shared a file keeps its text without the file once the file goes: Chatter is out of scope. A public link to a file may not come back with it. Without Query All Files, other users' files that no record of the checkpoint is attached to are not seen. A checkpoint taken before SandForge 1.70 holds no files: files added since stay, and the result names those attached to the records it deleted.
- **Documents of the Documents tab**, shared content kept in folders, as setup is: left out of every checkpoint.
- **Approvals and queued automation.** Approval history, and automation scheduled or paused during the session, are not rewound.
- **Records outside the checkpoint's objects** are never compared, except those the rewind's deletes take along, which the preview counts first.
- **Atomicity.** A rewind is not a transaction and does not freeze the org: it converges, then verifies.
- **The original Ids of records gone from the recycle bin.** A record the recycle bin no longer holds, or keeps for good, is made again with a new Id once that is accepted: its original Id cannot come back. A file is not made again, the checkpoint holding none of its body, nor a record deleted while the checkpoint was taken, whose values it does not hold: both are named, gone for good.
- **Conversions and activations.** A lead converted since stays converted, and a contract activated since stays activated: Salesforce takes back neither. The preview counts a lead converted since and a contract activated since among what a rewind cannot undo, and the result names each kept, never given back.
- **Production orgs, and any org other than the checkpoint's own**, such as a sandbox refreshed since: a replay sets the checkpoint's records up there instead, with new Ids ([Replay in another org](#replay-in-another-org)).
- **Unsupported object kinds**: big objects, external objects, Knowledge article versions, Data Cloud objects and platform events.
- **Backup or compliance archiving.** Checkpoints live on one machine, expire, and are readable by their owner alone.
- **Deletions Undo cannot bring back**, said in the preview and accepted first.

## Where checkpoints are kept

- **One store for the panel and the command line**: `~/.sandforge/checkpoints/`, or `checkpoints/` in the folder `SANDFORGE_JOURNAL_DIR` names. A checkpoint taken in the editor is rewound from the command line, and the other way round. Each org has a folder per Organization Id, so a refreshed sandbox starts a new one, and each checkpoint a folder of its own: its values, an index of them, the ids that were in the recycle bin when it was taken, the reads of its previews and the journals of its rewinds. What a replay wrote in another org is kept apart, in `replays/` beside `checkpoints/` (`.replays` in the folder `--store` names), so that its removal outlives the checkpoint; a file received to replay is kept in `.received` inside the store, apart from the checkpoints it rewinds. In a home folder kept in git that does not leave that folder out, a take, an import, a rewind and a replay say that git may commit it, records' values among it, with the line to add to its `.gitignore`: a command on stderr -- a take, an import and a replay under `notes` with `--json` too --, the panel in a notification, once a window.
- **Readable by you alone**: every folder is made readable by its owner only, and every file likewise, on macOS and Linux; a store another user of the machine owns is refused, since that user could read the snapshots and replace them before a rewind writes them back. Windows keeps no such modes, and a file there is as private as its folder: the store sits in your user profile, which other users of the computer cannot read by default, and one `SANDFORGE_JOURNAL_DIR` or `--store` names outside the profile gives the snapshots the access that folder gives ([What SandForge keeps on your machine](../faq.md#what-does-sandforge-keep-on-my-machine)).
- **For how long**: a checkpoint is kept 30 days unless kept until you delete it, the date written into it, so the panel and the command line delete it on the same day. It can be rewound to for as long as it is kept: only the records deleted since depend on the recycle bin, which keeps them 15 days, less long if it fills. Expired checkpoints, with every journal of their rewinds, and the journal of an org's last rewind once it can no longer be undone, are deleted as the first SandForge view of a window opens and as any command of `sandforge checkpoint` starts, each named. Undo reaches an org's last rewind alone: once a rewind of the org has ended, the journals of its earlier rewinds, which hold the values they wrote over, are deleted, each named in the log and in the command's output -- but for one stopped part way, which the next rewind of its checkpoint takes up, unless the org was rewound to another checkpoint since: that next one then starts afresh, its Undo gives the org back as the other left it, and the journal of the stopped one is deleted with the others as it ends. A rewind that wrote nothing deletes none, and keeps no journal of its own; nor does one stopped before it sent anything, which has nothing to take up. A preview's reads are kept a day.
- **One lock per org**: a take, a rewind or an undo of an org holds a lock in `~/.sandforge/locks/`, whatever store is used, and another take, rewind or undo of it is refused until it has ended; a lock whose process is gone is taken over. In the panel, a run of the window writing to the org -- a Forge clone, a Frozen load or its removal, a DataOps restore, masking run or erasure, an emptying or its undo, an Autopilot run, a Real-Time session that applies what it receives -- and a Sync or Seed run -- a CSV import and a clone from another org among them -- still writing to the org on this machine, refuse a take, a rewind and an undo too. A run of those of another window, a run on another machine, or of another user of this one, is not seen.
- **When an org goes**: disconnecting an org offers to delete its checkpoints with its backups, and a detected sandbox refresh lists its checkpoints as of the org before the refresh, which no longer rewind it and replay into it, or into another org.

## To another machine, and from one

A checkpoint of an org several people rewind -- a team's sandbox, a training org, a CI org -- goes to a teammate's machine as a file, encrypted, and is rewound from there to the same org. A checkpoint is never rewound into another org: it is replayed there, its records created again with new Ids ([Replay in another org](#replay-in-another-org)), a teammate's file with its key from the command line. The same pseudonymized data in each person's own org, versioned with a project, is the work of Frozen Dataset and `sandforge.yaml`.

- **Export…**, on a checkpoint's row, asks where to save the file in the editor's own save dialog, the checkpoint's id as its name rather than its name, which may carry a client's: the page never names a place on your disk, and the extension answers the file's name alone. The org is not contacted. The `.sfcheckpoint` file is readable by you alone on macOS and Linux, encrypted with AES-256-GCM but for its first line, which says the org's Organization Id, when the checkpoint was taken and how many records it holds -- neither the checkpoint's name, nor a user, nor an alias. It carries neither the journals of rewinds nor their Undo, which stay on this machine. A checkpoint being taken, one whose take failed or never ended, and one whose file cannot be read offer no Export…, and are refused before the dialog asks anything. One of the org before a sandbox refresh, or of a scratch org that has expired, is exported for a teammate who replays it: it rewinds no org any more. A file you confirm to replace in the dialog is replaced once the new one is whole.
- **The key** is 52 letters and digits in groups of four, drawn for that file, shown once in the dialog that follows the save, with **Copy the key**, and kept nowhere: **Done** takes it off the page, and a key lost is a file nobody can read -- export the checkpoint again for a new one. The dialog says: "Anyone who has this file and its key can read the N records it holds of \<org\>, personal data among them. Send the key another way than the file, and only to people who already see all data in \<org\>." The file does not expire: delete it once it has served.
- **Import…** asks for the file in the editor's open dialog, beside **Take a checkpoint** or on the page of an org with no checkpoint yet, and reads its first line alone. Before a key is asked, the org connected in SandForge under that Organization Id is asked live: another org -- a sandbox SandForge saw refreshed since is said so --, a production org and a user without View All Data and Modify All Data are refused, each with why, and so are a file that is no checkpoint file and one a newer SandForge made, which says to update SandForge. Nothing is kept. A file of an org not connected here says so, with its Organization Id: connect the org first. A file of another org is not imported, from the page or the command line: `sandforge checkpoint replay --file` replays it into an org of yours, the key standing for its sender's consent, without its org. Otherwise the dialog shows the org, the records and objects it holds, when it was taken, the SandForge that made it, its format and what it takes on this machine.
- **The key is typed hidden**, its dashes or not, in either case, and the checkpoint is kept 30 days unless **Keep until I delete it** is ticked. **Import** checks everything again, in the same order, then the key, the room on the disk, each block and each file the file holds, and the checkpoint's index made again and held to its counts: a key that is not the file's, a file changed or cut since it was exported, too little room, another checkpoint of its id kept here, are each refused with why, nothing kept. The same checkpoint kept here already is left as it is, and said so. Once imported, it is listed with the org's checkpoints, under the org's alias on this machine.
- **Before you import**, the dialog says three things: a field your user cannot see in the org is neither compared nor written back by a rewind from this machine, and its preview names it not compared; "Rewinds of \<org\> from two machines at once fight each other: the lock is per machine. Agree on who rewinds."; and the rewinds made from the machine it came from, and their Undo, stayed there.
- **Recorded** in Reports → Audit trail as Checkpoint export and Checkpoint import, with the records, the objects and the org, never the file's path nor the key.

The command line's `export` and `import` do the same without the editor: [From the command line](#from-the-command-line). The MCP server has neither: a key does not go through an agent.

## Replay in another org

A checkpoint returns its own org to a moment, and no other. Once that org is gone -- a sandbox refreshed, which is another org with another Organization Id, a scratch org expired, a teammate's org this machine never reached -- the checkpoint still holds the records, and a replay creates copies of them in another org: parents first, with new Ids, changing and deleting nothing that org holds. The sandbox the checkpoint's org became once refreshed is the usual one; a scratch org, a Developer Edition org or another sandbox take it too. Its own org never does: a replay into it is refused (`REPLAY_SAME_ORG`), and **Rewind…** brings it back to that moment.

A replay goes through Frozen Dataset's load, the checkpoint converted in memory and never written to disk: its guards, its dry run, its gates on what the other org runs and the emails it delivers, its mute, its checkpoint first, its verification and its removal are the load's ([Frozen Dataset](frozen-dataset.md#a-checkpoint-replayed-through-the-load)). Before you start, know what does not go across:

- **Files**: a checkpoint keeps no file's content, so files, attachments and documents are never replayed. Each is named, and the records they were attached to go without them.
- **Who and when**: the records' created and modified dates and users are the replay's own, as the platform sets them. Each record keeps its owner where the other org has the same active user -- by the same Id in a sandbox copied from the same production, or by the same username without a sandbox's suffix -- and goes to the user who replays otherwise; each is counted, with why.
- **Setup**: record types are found in the other org by their name, or by their Id, and a record whose type is not there takes the replaying user's default, named per object. A checkpoint taken before SandForge 1.81 keeps no record types, users, queues or standard price book, and its records take what the other org gives by default: the plan says which.
- **What the other org lacks**: an object it has not is left out, with the way to deploy it; a field it has not is left out and named; a record in a currency it has not activated, or a person account where it has none, is refused before anything is written; so is a record whose own org gives it no valid currency, `000` for one, which no org can activate: set one on it there and take the checkpoint again, or leave its object out; a lookup to a record neither replayed nor in the other org is emptied and named, or the record refused where the lookup is required, and so is what hangs from a refused record: an orphan is never written.
- **What it holds already**: a record the other org holds under the same Id, as a sandbox copied from the same production does, is linked and left as it is, and so is the relation of a contact it holds with its own account (`AccountContactRelation`); the one Salesforce makes with a contact the replay creates is given the role, the inactivity and the other fields the checkpoint holds. Custom settings are set up only when asked, a row the other org has already kept, never written over.
- **Real data**: a checkpoint of a Partial Copy or a Full sandbox, told by its data storage past a Developer Pro's 1,024 MB, or of a sandbox marked Staging, goes into another org masked only (`REPLAY_REAL_DATA`) -- but into that very sandbox refreshed, which held the same data. A sandbox's checkpoint taken before SandForge 1.81, which does not say which sandbox, is replayed masked, or unmasked once you declare it holds no real data, a declaration the audit trail keeps (`REPLAY_COPY_UNKNOWN`). Masking is a Forge clone's: the fields the detector names, people's first and last names among them, and those the org classifies as personal (Compliance Categorization, Data Sensitivity Level), each with the method of its kind, and the free text redacted where it stands -- its emails, phone numbers and identifiers, and the values the record's masked fields held, replaced, the rest kept. The take of a sandbox that may hold real data keeps how its org classifies the fields it holds, one Tooling request for ten objects, so that a replay masks by it once that org is gone; for a checkpoint that keeps none, the other org's classification is read in its place, as a sandbox of the same production holds the same. A first or a last name of people the checkpoint does not hold, hidden from the user it was taken as, or that the other org hides from the user who replays, is looked for in no text: the plan and the result name it, a text may still say it, with whose access to give (`hiddenNames` in `--json`). In the mode `everything`, the plan and the result name too the checkboxes that say what a person chose, an opt-out, a refusal or a consent, replayed as the checkpoint holds them while the others that say something of a person are unticked (`optOuts` in `--json`). An object neither answers for is masked by the detector alone, and the plan says so, with why. In the mode everything (`sandforge.anonymization.mode`, `--anonymize-everything`, `SANDFORGE_ANONYMIZATION=everything`), account and company names, an assistant's name, a name in a field such as Spouse_Name__c, websites, the rest of most addresses and a birthdate under a name such as DOB__c are masked too, and the free text is read for the names of the replay's other records too: a person's by first and last name together, a company's on the records tied to it, with its legal form or without it, each written as on its own record; a one-line text, such as a subject, is not read. Emails and phone numbers are made unreachable unless you keep them.
- **DataOps masked or erased its org since**: a checkpoint read before a DataOps masking of its org, on this machine, still holds the values from before it, and one read before a subject erasure may still hold the person. A replay that would set them up again in the other org is refused before it writes anything (`REWIND_PREDATES_ERASURE`, the code a rewind to such a checkpoint is refused with), the fields or the objects named and when, until it is accepted: a box under the simulation, `--accept-unmask` and `--accept-erased` on the command line, `accept` in a `sandforge.yaml`. To go without the values, mask the replay, or leave out the objects that hold them: the refusal names each only when it is enough. A field counts when a record of the replay holds a value of it that the replay does not mask itself, and a field a person account shares with its contact under the name the replay holds it by; one you chose to stop comparing counts too, since a replay sets it up all the same; and so does a text a masked replay only redacts, whose rest goes as it was read. An erasure counts whatever its objects, and only its acceptance lets the replay go. One DataOps made in the other org counts as well, whichever org that is and whenever it was, before the checkpoint was read or after: SandForge keeps the date and the objects of an erasure, never whose records they were, so the checkpoint may hold the same person, whom the replay would create again. The refusal and the box say which org each erasure was made in. The other org's maskings never count: masking the sandbox its org became once refreshed, then replaying the testers' records into it, asks nothing. A masking its own restore proved it put back whole no longer counts, until values read while it held are put back (see [Restore](dataops.md#restore)).
- **Size**: 100,000 records at most in one replay (`REPLAY_TOO_MANY`): replay it in parts, some objects at a time. The other org's data storage and the day's API requests are read first, as a load's are.

### In the panel

**Replay into \<org\>, refreshed…**, on the row of a checkpoint of the org before a sandbox refresh, and **Replay into an org…** open the replay of a checkpoint: on the row of a checkpoint that no longer rewinds its org, in the place of **Rewind…**, and under **More** on any other; on Home, **Replay…** beside the last checkpoint of a sandbox refreshed since; and on [Back into service](recovery.md), **Open the replay** at its fourth step, on the newest checkpoint taken before the refresh. The view says what a replay does, then:

- **Org to replay into**: the sandboxes, scratch orgs and Developer Edition orgs connected, the sandbox the checkpoint's org became once refreshed picked first and said so. The checkpoint's own org is not offered, nor a production org. A sandbox marked Staging, which may hold real data, is offered with its badge, the one Organizations gives it: its simulation reads it as any other's, and **Replay** asks you to type its name before it writes, as a rewind does; the extension compares that name with the org's own and refuses the replay without it (`REPLAY_STAGING_UNCONFIRMED`), before it reads anything of the org. Masking is the same as into any other org. A Frozen Dataset load into such a sandbox stays refused.
- **What the replay sets up**: the objects it holds, each ticked, those of files listed apart; who owns the records -- their owner where the other org has them, or you; the custom settings it holds; **Mask personal data**, ticked for a checkpoint that may hold real data, which its simulation refuses unmasked, and when `sandforge.anonymization.mode` is `everything`, in which it masks more, and unticks a checkbox that says something of a person, but for what they chose, an opt-out or a consent; and the box that declares a sandbox's checkpoint taken before 1.81 holds none once it is unticked; keeping emails and phone numbers. Where a replay of it into that org is still in place, **Replace the last replay** deletes what that replay created first, after its own confirmation, and keeps what it linked. Beside them, the boxes of a load: mute what the other org runs, accept what it runs and the emails it delivers, and **Checkpoint first**.
- **Simulate** reads the other org and writes nothing: what the replay would create, link and leave, per object, the owners, record types, refusals and lookups emptied, each with why, the files left, what it masks and redacts and where it read the org's classification, the data storage and the API requests it takes. **Replay** stays off until a simulation of the choices made exists, and a change of any of them asks for another; it creates no more than its simulation counted.
- **DataOps since the checkpoint**: under the simulation, the fields DataOps masked in the checkpoint's org after it was taken, or the objects it erased a person's records from, in that org or in the one the replay goes into, and when the last one ended. **Replay** stays off until each is ticked: **Replay the values from before the masking into \<org\>** and **Replay the erased people into \<org\>**. For a masking, the line above the box says how to replay without the values when there is a way: tick **Mask personal data**, untick the objects it names, then simulate again. Once ticked, the result says what the replay set up again, and the audit trail keeps that it was accepted.
- **Replayed into \<org\>**: what it wrote, then its verification, chained, and **Verify** to read the other org again. A replay stopped, or failed part way, says under its error what it had written of each object. Ended or stopped, it says what muting the automation of that org assigned and took back, and names the checkpoint **Checkpoint first** took, with the way to rewind to it. **Last replay** removes what the last replay into that org created, children first, the confirmation asked as a load's removal asks it, with its sweep of what the other org's automation made for it.
- **Replays of this checkpoint**: each org it was replayed into, when, and the records still there, or that they were removed; **Show \<org\>** picks that org, its last replay and its removal shown.

The panel replays the checkpoints of its own store. A `.sfcheckpoint` a teammate sent is not imported there for another org: the command line replays it.

### In a terminal

`sandforge checkpoint replay` and `sandforge checkpoint replays` (see [Every flag](#every-flag)):

```bash
npx sandforge checkpoint list --org <alias>          # a checkpoint that no longer rewinds names its replay
npx sandforge checkpoint replay --checkpoint <id> --target <alias> --dry-run
npx sandforge checkpoint replay --checkpoint <id> --target <alias> --yes
npx sandforge checkpoint replay --checkpoint <id> --target <alias> --verify
npx sandforge checkpoint replay --checkpoint <id> --target <alias> --remove
npx sandforge checkpoint replays --target <alias>
```

- **Which checkpoint**: `--checkpoint` takes its id, wherever it is kept, or its name or `latest` with `--from <alias|username|00D…>`, the org it was taken of as `list` names it, which is never reached. `list` gives, under a checkpoint that no longer rewinds its org, the replay to run, its dry run first, into the sandbox it became once refreshed, with `--mask` when its org may have held real data, and the day it is deleted from this machine: Keep it in the editor, or export it, to replay it after.
- **A file a teammate sent**: `--file <x.sfcheckpoint>`, its key from `--key-env <VAR>` or typed without echo, replays it without its org, the key standing for its sender's consent. Its first line says before the key is read whether it may hold real data, and such a file is refused unmasked. Its checkpoint is kept on this machine apart from the ones it rewinds, 30 days unless `--keep-days` says otherwise.
- **Dry run first**: `--dry-run` says what it would create, link, leave and refuse, writes nothing, and says every refusal a replay would meet under its code -- what the other org runs and sends, its API requests, and its data storage (`FROZEN_STORAGE_EXCEEDED`, which names `--objects` and `--exclude-object`), what DataOps masked or erased in the checkpoint's org since, or erased in the other org at any time (`REWIND_PREDATES_ERASURE`, which names `--accept-unmask` or `--accept-erased`, and `--mask` or `--exclude-object` where they are enough) --, then exits `1`. Refused by nothing, it gives the line that replays it, with every flag that changes what the replay does: its choices and the files `--owner-map` and `--replay-config` name, `--again`, its gates' answers, its checkpoint first and `--max-records`. Without it, the replay runs its dry run, asks -- with no terminal and no `--yes`, it stops there, exit `2` -- then creates no more than that dry run counted (`--max-records`).
- **The choices**: `--objects` and `--exclude-object`; `--owners same|me`, or `--owner-map <file.json>` naming who owns each user's records; `--link <Object=Field[,Field]>` to link records the other org holds with the same values rather than create them; `--custom-settings`; `--mask`, `--anonymize-everything` to mask more, or `--no-real-data` for a sandbox's checkpoint taken before 1.81; `--keep-contact-points`; `--replay-config <file.json>`, the load's part of a Frozen project's configuration. The panel offers neither `--link`, `--owner-map` nor `--replay-config`.
- **Its gates**: `--mute-automation`, `--accept-automation` and `--accept-emails`, as a Frozen load takes them, and its checkpoint first ([Before a run](#before-a-run)); a production org is refused before it is read. A replay from the command line types an org from the org itself, and reads the Staging mark the editor of this machine gives a sandbox, as a rewind and its undo do: it then asks for the other org's alias, typed, and with `--yes` is refused, nothing written, until the line gives `--accept-staging` (`STAGING_UNCONFIRMED`, exit `1`), which its dry run says; its masking is that of any other org. `--remove`, which deletes there, asks the same way.
- **Again, verified, taken back**: `--again` replays over what the replays before created there, deleted first, what they linked kept; `--verify` counts what the last replay created against what it said; `--remove` deletes it, children first, the checkpoint kept or not -- `--preview` says what it would delete, `--sweep` takes too what the other org's automation made for it (`--sweep-late` and `--sweep-untied` what it lists as made late or tied to nothing, each refused beside any run of the extension that wrote by then, `--sweep-list` lists it and deletes nothing), `--include-changed` what was changed since, or by someone else while the replay was still writing. A duplicate rule of the other org that alerts reports a replayed record alike to one the org held in a set of its own: the removal takes that set too, with its items, and keeps the org's record; a set that still reports two records or more the org held stays. Each run ends on the line that takes it back.
- **Where its replays are kept**: in `replays/` of the folder `SANDFORGE_JOURNAL_DIR` names, `~/.sandforge` by default, or `.replays` in the folder `--store` names, apart from the checkpoint: deleted or expired, the checkpoint takes nothing of them, and `delete` names the replays it leaves in place. `replays` lists them, and what each still holds in its org, without contacting any org.

A replay ends as a Frozen load does: `0` its dry run said, or the replay done and verified; `1` refused before it wrote -- `REPLAY_SAME_ORG`, `REPLAY_REAL_DATA`, `REPLAY_COPY_UNKNOWN`, `REPLAY_TOO_MANY`, `REPLAY_NOTHING`, a target refused, what it runs or sends unanswered -- or failed; `2` a bad line or a question with no terminal; `3` done with records refused or left, or its verification partial.

## What it costs

A take, a rewind and an undo each say before they start about how many API requests they send, and are refused when that is more than the org has left today; a preview says what its rewind would send. Up to five queries go in one call, which the org counts as one request. A preview of a rewind that deletes more than 200 records of an object on their own asks, as the rewind's removal will, which of the object's relationships any record of the org points through, one row each: those alone are priced for each 200 records, and a rewind limited to some objects is priced with its read of every object. Past 10,000 records of an object, a rewind's or an undo's deletes go through Bulk API jobs, each one request per call it sends -- opened, its records sent, closed, each read of its state, its results read -- and none per record: a job of 200 deletes cost five on a scratch org. The take counts what it sent, phase by phase, beside what it estimated. Measured on a scratch org of about 200 objects holding 64 records: a take sent about 160 requests and lasted about 70 seconds, and took 0.84 MB on disk before checkpoints were compressed, most of it the list of the objects kept and left out, and the field prints; a preview sent about 80 requests in under a minute. A Developer Edition org has 15,000 API requests a day.

On disk, the take says before it runs about what it will take: the file that lists every object it keeps and every one it leaves out, counted as it will be written, the field prints, measured on them, and about 300 bytes a record for its values and their index. On an org of a few hundred objects, most of them empty, that list is most of it. The values and the field prints are compressed as they are read, gzip files any `gzip -dc` reads, never written plain first: compressed is not encrypted, and they stay readable by you alone. A checkpoint taken by an earlier SandForge holds them plain and is read as it is, never converted; an earlier SandForge lists a checkpoint taken since, says its index is damaged and writes nothing. A rewind's journal holds the values it wrote over, plain, for as long as it can be undone.

## From the command line

`sandforge checkpoint` takes, lists, previews, rewinds, undoes, deletes, exports, imports and replays checkpoints without the editor, over the same store, from the `sandforge` npm package (`npx sandforge checkpoint …`) or from a checkout of this repository (`pnpm install` and `pnpm build:shared` first):

| Command   | What it does                                                                                                                                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `take`    | Reads the org's records and keeps them as a checkpoint: every object people work in, or the ones `--object` names; `--estimate` says the records, API requests, time and disk it would take, and stops                                                                                                 |
| `list`    | Names the checkpoints kept, newest first, with what a rewind and an undo can still reach; without `--org`, every org of the store. It never contacts the org                                                                                                                                           |
| `preview` | Says what a rewind would delete, give back and bring back, who last changed it, and what it and an undo cannot take back; writes nothing. `--fail-on-change` exits `3` when the org differs from the checkpoint; `--object` previews a rewind of some objects                                          |
| `rewind`  | Shows the preview, asks you to type the org's alias exactly as `--org` gives it, then rewinds from that preview as it read the org; `--dry-run` stops after the preview, on exit `1` when the rewind would be refused; `--object` rewinds some objects alone                                           |
| `undo`    | Takes back the org's last rewind, once you type the org's alias exactly as `--org` gives it; without `--checkpoint`, the rewind of the checkpoint the last rewind went back to                                                                                                                         |
| `delete`  | Deletes a checkpoint, or with `--all` every checkpoint of the org, from this machine, after asking; the org is not touched, and never contacted                                                                                                                                                        |
| `export`  | Writes a checkpoint to a `.sfcheckpoint` file, encrypted under a key shown once on stderr, or the one `--key-env` names, for a teammate who rewinds the same org; the org is not contacted                                                                                                             |
| `import`  | Keeps a `.sfcheckpoint` file as a checkpoint of the org on this machine once the org answers that it is the file's and its user sees all data, the key typed without echo or read from `--key-env`                                                                                                     |
| `replay`  | Sets a checkpoint's records up again in another org, with new Ids, its own org never reached -- the sandbox it became once refreshed, a scratch org, a file a teammate sent with `--file`: its dry run first, then a question; `--dry-run` stops there, `--verify` checks it, `--remove` takes it back |
| `replays` | Names the replays kept on this machine, and what each left in its org; `--target` names those into one org. It never contacts an org                                                                                                                                                                   |

- **Which checkpoint**: `--checkpoint` takes an id, a name or `latest`, the default. `rewind --yes` and `undo --yes`, which do not ask, need it named by its id or its name: `latest` could be a checkpoint taken since by someone else. A name two checkpoints share is refused, exit `2`, with their ids.
- **The acceptances**: `--accept-automation` for automation that runs as records are updated, deleted or brought back, `--accept-no-undo` for deletions Undo could not bring back, `--accept-recreate` for the records the recycle bin no longer gives back, made again with new Ids, `--accept-outside` for the records outside a checkpoint of picked objects, `--accept-unseen`, for a user without View All Data and Modify All Data, for the records of objects the user is not proven to see that the records it deletes take along, `--accept-erased` for a rewind to a checkpoint taken before a DataOps subject erasure, which brings the person back, and `--accept-unmask`, which gives back the fields a DataOps masking wrote over since -- left masked and named otherwise, `left masked` after the rewind and under `maskedSince` and `verify.notCompared` in `--json`. `--accept-staging`, on `rewind` and `undo`, answers what a write to a sandbox marked **Staging** asks when `--yes` leaves nobody to ask: without it such a rewind, or undo, that deletes anything or writes to more than 10,000 records is refused, `STAGING_UNCONFIRMED`, exit `1`, nothing written, and `preview` and `rewind --dry-run` say so; without `--yes`, the question itself says the sandbox is marked Staging. `--accept-unmask` and `--accept-erased` stand for whatever DataOps had masked or erased by the time the command writes, a rewind's, an undo's and a replay's alike, through MCP too: when DataOps ran since you read the list, read it again with `--dry-run`, or for an undo in what it says before its question. Without `--accept-outside`, the records they hang from stay: the line under the three numbers says how many it keeps, why, and how many it deletes with the flag, and the records outside are said kept with them; without any other, such a rewind writes nothing, exit `1`. What Undo couldn't bring back is counted in the table's `Can't undo` too, and an undo says, before it asks, how many of the records the rewind deleted it tries that the rewind said it couldn't bring back.
- **The emails it sends**: `--accept-emails` on `rewind` and `undo` is the preview's **Let \<org\> send these emails**: where the org delivers the emails of what still runs as it writes, or would not say whether it does, a rewind or an undo without it writes nothing, `EMAILS_DELIVERED`, exit `1`; `rewind --dry-run` says it with its code, and `--json` under `wouldBeRefused`. `--accept-automation` never stands for it, so a CI script that rewinds an org on All email is refused until it adds the flag; a scratch org is not on No access by default. `EMAILS`, past the day's limit, has no flag.
- **Muting the org's automation**: `--mute-automation` on `rewind` and `undo` keeps quiet, for that rewind or undo alone, what the org's own bypasses keep quiet, assigning the user it writes as the permission sets holding them and taking them back as it ends; what still runs still needs `--accept-automation`, and what of it sends still needs `--accept-emails`. A mute refused before the first write -- a production org, a user who may not assign permission sets -- refuses the rewind or the undo, nothing written, named with every other refusal of its gate: those after it are judged as the mute's plan would leave what runs, as `--dry-run` judges them. The lease's own requests -- who the user is, the reads of the sets, each assignment and its taking back, and the leases other runs left past their end, taken back first -- count among the API requests the preview says and the gate holds the day to, named apart when it refuses. See [Muting the target's automation for a run](../faq.md#muting-the-targets-automation-for-a-run).
- **Bounds, for a rewind nobody watches**: `--max-records <n>` refuses a rewind that would delete, give back, bring back and make again more than `<n>` records together, and `--refuse-when-active` one of an org where anyone but the user it writes as and the org's Automated Process changed records of the checkpoint's objects in the hour before it read the org, the refusal saying how many people and naming none. Each is checked on the preview the rewind then acts on, before it writes, exit `1`; with `--yes` in a cron job or a CI step, they stand in for the person who would read that preview. Where people sign in as the user SandForge connects as, their changes are that user's, and are not told apart.
- **One object, or a few**: `preview --object Contact` and `rewind --object Contact --object Case` limit the rewind to the objects named, each repeated `--object` one more; an object the checkpoint does not hold is refused, exit `2`, before the org is reached. The org is still read whole, and the preview's numbers, its estimate and the automation it reads are those of a rewind of the objects named. The rewind never adds what they depend on: it leaves what cannot be rewound without another object, says why, and names the `--object` to add -- records that come back from the recycle bin only with a parent left deleted (contacts deleted with their account, products with their opportunity); a lookup naming a record left deleted, which Salesforce refuses, the record's other fields given back; a record created since that records of an object not named created since hang from, kept unless `--accept-outside`, or that a record of the checkpoint was moved under, kept; the values products created since hold in place on their opportunity, its other fields given back. It writes the other objects only to delete again the records created since that come back with a record it brings back; and, with `--accept-outside`, the records of them created since under a record it deletes go to the recycle bin with it -- a contact's relations, with the contact --, said by its preview (`also deleted with them, outside the objects named`), counted among what it deleted and among what its undo brings back -- an order of them past Draft set back to Draft first, as Salesforce would otherwise keep its account, which its preview says (`set back to Draft first`), and brought back a draft by its undo, and a record of the objects named that hangs from one of them going with it too; one of them that points at a record the rewind deletes after it, through a lookup that forbids deleting that record first, would stay in the recycle bin for good: deleted on its own first, said (`also deleted on their own, outside the objects named`), it needs `--accept-no-undo`. A contact's relation to its own account stays with its contact when the rewind leaves the contact: Salesforce deletes it only with the contact. A record of an object not named that looks up a record it deletes has that lookup emptied by Salesforce, as any delete empties it. Once read again, the objects named alone are compared: exit `0` when they match, whatever still differs in the others, which `--json` names (`notRewound`), and the histories of Seed, Sync and Forge mark as rewound only the runs on the objects named.
- **Fields not to compare**: `take --ignore-field Case.Last_Touched__c`, or `rewind --ignore-field …` once, kept in the checkpoint from then on, by a `--dry-run` too, which writes nothing to the org: a field your automation sets on every save otherwise keeps every rewind partial.
- **What its write check sees**: the org's lock alone. A take, a rewind or an undo of the org under way on this machine, in the editor or in another command line, refuses a take, a rewind and an undo; the runs the panel sees writing to the org are not seen here. What any other run changes after the preview read the org is left as it made it, and said: a masking, a load or an edit of the user the rewind writes as too, when it came before the rewind's first write -- while the command waited for the alias, say. They are listed with the reason `changedSincePreview`, exit `3`, or `1` when they were all there was to rewind and nothing was written, and another rewind takes them.
- **No terminal**: a rewind, an undo or a delete without `--yes` in a CI step stops at its question, exit `2`, having written nothing.
- **Stopping**: Ctrl-C stops a take between two reads, and nothing of it is kept; a second Ctrl-C ends it at once, and leaves a checkpoint listed as never taken, which `delete` removes. Ctrl-C, SIGTERM or SIGHUP stops a rewind or an undo before its next call to the org, exit `130`, `143` or `129`, and leaves its journal: `rewind` again takes up from what still differs, and `undo` still returns the org to how it was before the rewind.

Exit codes: `0` done -- with `--object`, the objects named match; `1` refused before it read or wrote, or nothing done; `2` a bad command line, a `--checkpoint` name several checkpoints have, an `--object` the checkpoint does not hold, `rewind` or `undo` with `--yes` and no checkpoint named, or a question with no terminal; `3` partial -- records still differ, each said with why, those someone changed before an undo wrote them among them, of the objects named alone with `--object`; with `--fail-on-change`, the org differs, a field it compares deleted or hidden since in an object something moved in counting as a difference, and not a field added since, one set aside with `--ignore-field`, nor one it never held, a formula or a roll-up; a `delete` kept some checkpoints, each said with why -- and fields set aside with `--ignore-field` do not count; `4` unstable, someone else changed records during the rewind, or changed records an undo had given back. With `--json`, the answer goes alone on stdout and every other line on stderr; [Every flag](#every-flag) gives its shape for each command.

An AI agent runs these commands as the tools of the MCP server of this repository -- `checkpoint_take`, `checkpoint_list`, `checkpoint_preview`, `checkpoint_rewind`, `checkpoint_undo`, `checkpoint_delete`, and for a replay into another org `checkpoint_replay` and `checkpoint_replay_remove` -- each answering with this script's JSON, a rewind, an undo, a delete, a replay or its removal only with the org's alias given again as `confirm`: [SandForge for AI agents](../mcp.md).

### A pool of scratch orgs, rewound between suites

Rewinding a scratch org between two test suites -- UI or end-to-end tests, UAT, integrations, not Apex tests, which roll back on their own -- returns it to its seeded state without creating another, and so without spending the Dev Hub's daily scratch-org allocation:

```yaml
env:
  SANDFORGE_JOURNAL_DIR: sandforge-journal # in the workspace, in a cache only this pipeline reads
steps:
  # once per org of the pool
  - run: sf org create scratch --definition-file config/project-scratch-def.json --alias pool-1
  - run: pnpm exec tsx packages/extension/cli/sandforge-seed.ts --target pool-1 --template <id> --json
  - run: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts take --org pool-1 --name baseline --keep-days 0 --json
  # between two suites
  - run: npx playwright test
  - run: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts preview --org pool-1 --checkpoint baseline --json > drift.json
  - run: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts rewind --org pool-1 --checkpoint baseline --yes --accept-automation --accept-emails --accept-no-undo --json
```

- The scratch orgs read here were on All email: `--accept-emails` lets their flows send as the rewind writes. On System email only, set under Deliverability in the org's Setup, none goes out and the flag is not needed. Exit `3` marks the org dirty: do not give it back to the pool. Exit `4` means something still writes to it, an integration say.
- One org per suite running at the same time: a rewind takes back a neighbouring suite's work with the rest. `--max-records <n>` refuses a rewind of more than `<n>` records -- a suite that wrote far more than it should, say -- and `--refuse-when-active` one of an org someone other than the user it writes as changed in the hour before: exit `1`, nothing written.
- The checkpoint holds the records' values unencrypted: keep `sandforge-journal/` in a cache only the pipeline reads, never in a public artifact. `undo` works in a pipeline as anywhere, but is seldom needed there: the journal of the checkpoint's last rewind is deleted once that rewind can no longer be undone, 15 days after it.

### Every flag

What `pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts --help` prints:

```text
sandforge checkpoint — take a checkpoint of an org's data, and rewind the org to it, without the editor.

Examples (DEV stands for the sf alias of your org):
  pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts take --org DEV --name before-tests
  pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts rewind --org DEV --checkpoint before-tests --dry-run
  pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts rewind --org DEV --checkpoint before-tests

Usage:
  pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts <command> --org <alias> [options]

Commands:
  take      read the org's records and keep them as a checkpoint on this machine
  list      name the checkpoints kept, newest first, with what a rewind and an undo can still reach
  preview   say what a rewind would delete, give back and bring back, who last changed it, and what
            it and an undo cannot take back; writes nothing
  rewind    return the org to a checkpoint: bring back from the recycle bin the records deleted
            since, give the records changed since their values back, delete the records created
            since, and put the files attached to its records back as they were — whoever made the
            changes; keep what it changes so it can be undone; then read the org again
  undo      take back the org's last rewind: bring back what it deleted, give back what it wrote
            over, send back to the bin what it brought back; what anyone changed since the rewind,
            or someone else while it was still writing, stays, and is said
  delete    delete a checkpoint from this machine; the org is not touched
  export    write a checkpoint to a .sfcheckpoint file, encrypted, for a teammate who rewinds the
            same org from another machine; the org is not contacted
  import    keep a .sfcheckpoint file a teammate exported as a checkpoint of the org on this
            machine, once the org answers that it is the file's, and its user sees all data
  replay    set a checkpoint's records up again in another org, with new Ids — the sandbox its
            org became once refreshed, another sandbox, a scratch org —, its own org never
            reached: its dry run first, then a question; nothing the other org holds is changed
            or deleted, and --remove takes it back
  replays   name the replays kept on this machine, and what each left in its org; no org is
            contacted

Required:
  --org <alias>                  sf CLI alias of the org (list: every org of the store without it;
                                 replay names --target instead)

take:
  --name <text>                  what it is called (default: the date and time)
  --object <ApiName>             an object to keep; repeat for more (default: every object people
                                 work in, empty ones included, setup and log objects left out)
  --exclude-object <ApiName>     leave an object out; repeat for more
  --custom-setting <ApiName|all> keep a custom setting, or all of them, which a checkpoint leaves
                                 out unless named: a rewind sets their rows back, an integration's
                                 endpoint or an admin's switch among them; repeat for more; needs
                                 Customize Application
  --ignore-field <Object.Field>  do not compare a field, nor write it back (one your automation sets
                                 on every save); repeat for more
  --max-total <n>                refuse, before reading, more than <n> records (default: 500000,
                                 1000000 at most)
  --keep-days <n>                when it expires (default: 30; 0 keeps it until deleted)
  --estimate                     say the records, API requests, time and disk it would take, then stop
preview, rewind, undo, delete, export:
  --checkpoint <id|name|latest>  which one (default: latest, for undo the one the last rewind went
                                 back to; rewind and undo with --yes need it named, by id or name)
preview, rewind:
  --object <ApiName>             limit the rewind to an object of the checkpoint; repeat for more
                                 (default: every object). It writes the others only to delete again
                                 the records made since that come back with a record it brings
                                 back, and never adds what the objects named depend on: what it
                                 leaves of them for that is said, with the --object to add
preview:
  --fail-on-change               exit 3 when the org differs from the checkpoint
rewind:
  --dry-run                      the preview, then stop: exit 1 when a rewind with these flags
                                 would be refused, which a preview, given none, does not judge
  --accept-automation            rewind even when the org runs flows, Apex triggers, processes or
                                 workflow rules as records are updated, deleted or brought back;
                                 without it such a rewind writes nothing, exit 1
  --accept-emails                rewind even when the org delivers every email its automation
                                 sends (Setup > Deliverability: All email), or would not say
                                 whether it does, and what still runs as it writes sends some:
                                 they go to the addresses the records and the alerts name, and to
                                 the records' owners. Without it such a rewind writes nothing,
                                 exit 1. --accept-automation never stands for it. Read with one
                                 line of anonymous Apex that sends nothing, only when something
                                 that still runs sends an email; what Apex triggers send is not
                                 read
  --mute-automation              mute the org's automation for the rewind through its own bypass:
                                 assign the user it writes as, for the rewind alone, the permission
                                 sets holding the custom permissions its flows, processes and
                                 workflow rules test to stay quiet, and take them back as it ends;
                                 what no bypass keeps quiet still runs, and still needs
                                 --accept-automation. Refused on a production org and for a user
                                 who cannot assign permission sets, exit 1; with --dry-run, says
                                 what would be muted, or why it would be refused, and assigns
                                 nothing
  --accept-no-undo               rewind even when undo could not bring back some records it deletes
                                 (objects Salesforce undeletes only with their parent, such as
                                 OpportunityLineItem); without it such a rewind writes nothing, exit 1
  --accept-recreate              make again, with new Ids, the records deleted since that the
                                 recycle bin no longer gives back: what outside Salesforce names
                                 their old Ids no longer finds them; without it a rewind that
                                 counts such records writes nothing, exit 1, and one Salesforce
                                 answers is no longer in the bin as it brings it back is left,
                                 named
  --accept-outside               (a checkpoint of picked objects) also delete the records outside it
                                 created under records it deletes, and the files it deletes that are
                                 attached outside it too; without it those parents stay, and those
                                 files are only removed from its records
  --accept-unseen                (a user without View All Data and Modify All Data) delete records
                                 whose delete takes along records of objects the user is not
                                 proven to see whole — tasks and events always: the preview names
                                 those objects, and no count holds what goes with them; without it
                                 such a rewind writes nothing, exit 1
  --accept-unmask                give back the fields a DataOps masking on this machine wrote over
                                 since the checkpoint was taken: it holds the values from before,
                                 and the org is unmasked. Without it those fields are left as
                                 they are, neither compared nor written back, and named
  --accept-erased                rewind even though a DataOps subject erasure on this machine ended
                                 since the checkpoint was taken: it still holds the person's
                                 records, and the rewind brings them back. Without it such a
                                 rewind writes nothing, exit 1
  --accept-staging               with --yes, rewind a sandbox marked Staging, which may hold real
                                 data, though the rewind deletes records there or writes more than
                                 10,000: what Production Guard asks in the extension, and this
                                 command's own question says. Without it such a rewind writes
                                 nothing, exit 1 (STAGING_UNCONFIRMED)
  --max-records <n>              refuse, before it writes, a rewind that would delete, give back,
                                 bring back and make again more than <n> records together, exit 1:
                                 with --yes in a cron job or a CI step, what stands in for reading
                                 the preview
  --refuse-when-active           refuse, before it writes, a rewind of an org where anyone but the
                                 user it writes as and the org's Automated Process changed records
                                 of the checkpoint's objects in the hour before it read the org,
                                 whose work it would take back, exit 1; the refusal says how many
                                 people. Where people sign in as the user SandForge connects as,
                                 their changes are that user's, and are not told apart
  --ignore-field <Object.Field>  stop comparing a field from now on; kept in the checkpoint, by a
                                 --dry-run too
  --yes                          do not ask before writing; without it and with no terminal — a CI
                                 step — it stops at its question, exit 2, having written nothing
undo:
  --accept-automation            as for rewind
  --accept-emails                as for rewind
  --mute-automation              as for rewind
  --accept-unmask                undo even though a DataOps masking on this machine ended since the
                                 rewind and wrote over fields it brings back values of: a record
                                 the rewind deleted, or one outside the checkpoint that went with
                                 it, was in the recycle bin, unmasked, and comes back with its
                                 values. Without it such an undo writes nothing, exit 1
                                 (REWIND_PREDATES_ERASURE)
  --accept-erased                undo even though a DataOps subject erasure on this machine ended
                                 since the rewind: what it brings back may be the person's. Without
                                 it such an undo writes nothing, exit 1 (REWIND_PREDATES_ERASURE)
  --accept-staging               as for rewind
  --yes                          as for rewind
delete:
  --all                          every checkpoint of the org
  --yes                          do not ask
export:
  --out <file>                   the file to write; refused when one is there already
  --key-env <VAR>                encrypt under the key this environment variable holds, one an
                                 export showed (a CI step's secret); without it a new key is
                                 drawn and shown once, on stderr
import:
  --file <file>                  the .sfcheckpoint file
  --key-env <VAR>                read the key from this environment variable; without it the key
                                 is asked on the terminal, not echoed, and with no terminal it
                                 stops, exit 2, having imported nothing
  --keep-days <n>                when it expires on this machine (default: 30; 0 keeps it until
                                 deleted)
replay:
  --checkpoint <id|name|latest>  which one: by its id, wherever it is kept (list names it); by its
                                 name, or latest, with --from
  --from <alias|username|00D…>   the org it was taken of, as list names it; refreshed or expired
                                 since, it is not reached
  --file <file>                  a .sfcheckpoint file a teammate sent, in place of --checkpoint:
                                 replayed without its org, the key standing for the teammate's
                                 consent; its checkpoint is kept on this machine apart from those
                                 it rewinds. A file of a Partial Copy, a Full or a Staging sandbox
                                 is refused unmasked before its key is read
  --key-env <VAR>                with --file: the environment variable that holds its key; without
                                 it the key is asked on the terminal, not echoed, and with no
                                 terminal it stops, exit 2
  --keep-days <n>                with --file: when its checkpoint expires here (default: 30; 0 keeps
                                 it until deleted)
  --target <alias>               the org the records go into: a sandbox, a scratch org or a
                                 Developer Edition org; never a production org nor the
                                 checkpoint's own org, which rewind brings back. Into a sandbox
                                 the editor of this machine marks Staging, it asks for that org's
                                 alias, and is refused where nobody answers (--accept-staging)
  --dry-run                      say what it would create, link, leave and refuse, and write
                                 nothing
  --objects <A,B>                replay these objects alone (default: every object it holds);
                                 separate with commas, or repeat
  --exclude-object <ApiName>     leave an object out; repeat for more
  --owners same|me               same (default): a record keeps its owner where the other org has
                                 that user active — by its Id, or by its username without a
                                 sandbox's suffix —, and goes to the user who replays otherwise;
                                 me: every record to the user who replays
  --owner-map <file.json>        {"<user Id there>": "<user Id here>"}: who owns the records of
                                 each user of the checkpoint's org, an active user of the other org
  --link <Object=Field[,Field]>  link to the records of an object the other org holds with the
                                 same values of these fields, rather than create them; repeat
  --custom-settings              set up the custom settings the checkpoint holds too; a row the
                                 other org has already is kept, never written over
  --mask                         mask personal data as a Forge clone does: the fields the detector
                                 names (the first and last names of people among them) and those
                                 the org classifies, as the take kept it or the other org holds
                                 it, the free text redacted where it stands;
                                 required of a checkpoint of a Partial Copy, a Full or a Staging
                                 sandbox, told by its data storage and its mark
  --anonymize-everything         mask, and account and company names, an assistant's name, a name
                                 in a field such as Spouse_Name__c, websites, the rest of most
                                 addresses and a birthdate under a name such as DOB__c too, and
                                 in the long texts the full names of the replay's other people;
                                 a one-line text is not read; SANDFORGE_ANONYMIZATION=everything
                                 does the same, and a value other than everything and standard is
                                 refused, exit 2
  --no-real-data                 declare that a sandbox's checkpoint taken before SandForge 1.81,
                                 which does not say which sandbox, holds no real data: replayed
                                 unmasked, the declaration kept in the audit trail
  --keep-contact-points          keep emails and phone numbers as they are (default: made
                                 unreachable, addresses in .invalid and numbers that ring nobody)
  --replay-config <file.json>    the load's part of a Frozen project's configuration: required field
                                 defaults, lookup placeholders, picklist rules, identity keys, …
  --again                        replay over what the replays before created there, which goes
                                 first; what they linked stays
  --max-records <n>              the most records it may create (default: the count of the dry run
                                 it reads first)
  --mute-automation              mute what the other org runs as the replay writes, or as --remove
                                 deletes, through its own bypass, for that run alone, as a Frozen
                                 load does; what no bypass keeps quiet still needs
                                 --accept-automation
  --accept-automation            write, or delete, although the other org runs flows, Apex
                                 triggers, processes or workflow rules as it does: named first,
                                 and without it such a replay writes nothing, exit 1
  --accept-emails                write although the other org delivers the emails what still runs
                                 sends, or would not say: without it such a replay writes nothing,
                                 exit 1
  --accept-unmask                replay even though a DataOps masking of the checkpoint's org ended
                                 on this machine since it was read, and wrote over fields the
                                 replay would set up as they were before: the dry run names them.
                                 Without it such a replay writes nothing, exit 1
                                 (REWIND_PREDATES_ERASURE). A field --mask masks, or of an object
                                 left out, asks nothing
  --accept-erased                replay even though a DataOps subject erasure of the checkpoint's
                                 org ended on this machine since it was read, or one was made in
                                 the other org: the checkpoint may still hold the person. Without
                                 it such a replay writes nothing, exit 1 (REWIND_PREDATES_ERASURE)
  --accept-staging               with --yes, replay into a sandbox marked Staging on this machine,
                                 which may hold real data, or with --remove, delete there; without
                                 it, exit 1 (STAGING_UNCONFIRMED), nothing written, and the dry run
                                 and the removal's --preview say so
  --checkpoint-first             take a checkpoint of what the replay writes in the other org
                                 before its first write: a rewind to it takes the replay back, and
                                 the work of anyone else on those objects since
  --checkpoint-keep-days <n>     the days that checkpoint is kept on this machine (default: 7)
  --checkpoint-exclude-object <ApiName>
                                 leave an object out of that checkpoint; repeat for more
  --yes                          do not ask before it writes, nor before --remove deletes; without
                                 it and with no terminal, it stops at its question, exit 2
  --verify                       verify the last replay into the other org: what it created there,
                                 counted against what it said it created
  --remove                       delete from the other org what the replays created there, children
                                 first, the checkpoint kept or not; --preview says what it would
                                 delete; --sweep takes too what the other org's automation made for
                                 them, and --sweep-list lists it and deletes nothing;
                                 --include-changed takes too what was changed since, or by
                                 someone else while a replay was still writing
  --sweep-late                   with --sweep: take too what it lists as made late, refused when
                                 a run whose records nothing names (Autopilot, Frozen, a restore,
                                 a rewind, another replay, any run of the extension) wrote by
                                 then; with --sweep-list, say what it would take
  --sweep-untied                 with --sweep: take too what it lists as tied to nothing of the
                                 replay, refused when another run of this machine wrote to the
                                 other org meanwhile; with --sweep-list, say what it would take
  --accept-unread-call <Object>@<date>, --accept-unread-job <id>
                                 with --remove: settle at your word, deleting nothing, a call of
                                 a replay no sweep can check any more, or a Bulk API job the
                                 other org can no longer be asked about, as the removal of
                                 "sandforge frozen" does. Until then a replay of the checkpoint
                                 into that org is refused. The command ends there
replays:
  --target <alias|00D…>          the replays into this org alone
Options:
  --store <dir>                  where checkpoints live (default: ~/.sandforge/checkpoints, or
                                 checkpoints/ in the folder SANDFORGE_JOURNAL_DIR names); the
                                 replays of its checkpoints are kept in it too, in .replays
  --json                         the answer alone on stdout, every other line on stderr
  --help                         this text

A production org is refused before anything is read or written, exit 1. No flag lifts it.
With View All Data and Modify All Data, the user the alias connects as sees every record and
rewinds whoever changed it; import needs both. Without them, take holds only the objects the
user has View All and Modify All on, or, for an object with no permissions of its own, on every
record it hangs from — never tasks and events, products and price books, files or custom
settings — and preview, rewind and undo read those permissions again: an object no longer held
is not read, and is left as it is; what another user deleted since stays in the recycle bin,
named; undo takes back the user's own rewind alone. A checkpoint that keeps custom settings
needs Customize Application too: View All Custom Settings reads them, never writes them.
A checkpoint holds the records' values as the org held them, personal data among them,
unencrypted, in files only you can read; on Windows, which keeps no such modes, as private as
their folder: your user profile for the default store, the folder itself for a --store or a
SANDFORGE_JOURNAL_DIR outside it. Expired checkpoints are deleted as any command starts,
each named.
list and delete read this machine alone and never contact the org. An org's checkpoints are the
ones taken under its alias or username, and the others kept of the same Organization Id.
export never writes a checkpoint unencrypted: AES-256-GCM, under a key of 52 letters and digits
shown once and kept nowhere. Anyone who has the file and its key reads every record it holds:
send the key another way than the file, and only to people who already see all data in the org.
The file does not expire: delete it once it has served. It carries neither the journals of
rewinds nor their undo, which stay on this machine.
import reads the file's header, then asks the org: another org, a production org, a user without
View All Data and Modify All Data, a file a newer SandForge made, are each refused before the key
is asked. A wrong key, or a file changed since it was exported, is refused before anything is
kept. A checkpoint kept already the same is left as it is, exit 0; another of its id is refused.
The lock against two rewinds at once is per machine: agree on who rewinds the org.
replay never reaches the checkpoint's own org. It reads the other org, then creates copies of
the checkpoint's records there, parents first, with new Ids, and changes or deletes nothing that
org holds. A checkpoint keeps no file's content: files, attachments and documents are never
replayed, each named. Owners, record types, currencies, person accounts and the standard price
book are read from the other org, and every record that does not go across as it was is said,
with why: a checkpoint taken before SandForge 1.81 keeps no record types, users or price book,
and its records get the other org's. Its created and modified dates and users are the replay's.
A replay runs its dry run first, asks, then creates no more than that dry run counted. What it
wrote is kept on this machine apart from the checkpoint (replays/ beside checkpoints/, or .replays
in the folder --store names), and --remove takes it back once the checkpoint is deleted. A
checkpoint of a Partial Copy, a Full or a Staging sandbox replays masked only, but into that
sandbox refreshed; delete names the replays a checkpoint leaves in place.
rewind shows its preview and asks you to type the org's alias exactly as --org gives it before it
writes, then rewinds from that preview as it read the org: a record someone changes after it read
is left as they made it, and said. Just before its first write it asks the org what changed
since, so what the user it writes as changed while it waited for the alias is left too, and
listed as changed since the preview, exit 3, or 1 when that leaves nothing to rewind; what that
user changes after that first write is taken for the rewind's own, and rewound. undo says what it
takes back and asks the same before it writes. It leaves what anyone changed since the rewind, but
takes a change made less than 10 seconds after the rewind's last write, by the user it wrote as,
for the rewind's own, and undoes it with it: change the record again before undo to keep it. A
take, a rewind or an undo of the org under way on this machine, in the editor or in another command
line, refuses a rewind and an undo; other runs writing to the org are not seen here, and what one
of them changes after the preview read the org is left and said the same way.
Ctrl-C stops a take between two reads, and nothing of it is kept; a second Ctrl-C ends it at once,
and leaves a checkpoint listed as never taken, which delete removes. Ctrl-C stops a rewind or an
undo before its next call to the org, and leaves its journal: rewind again takes up from what still
differs, and undo still returns the org to how it was before the rewind. What the stopped rewind was
accepted, of the records and the automation it was asked about, is not asked again: it needs none of
those flags, and its preview names them. --accept-outside is always yours to give. A rewind stopped
before it sent anything leaves none, and the undo of the rewind before it stays offered.

A record someone changes while rewind or undo gives values back is left as they made it too: right
before each update, of 200 records at most, the org is asked again who last changed them, and
when. A change made between that read and the update, a second or so, is written over: Salesforce
takes no condition on an update. Where the org keeps the field history of the field, rewind names
who made it, and exits 4, unless it is stopped part way: it then does not read that history, and
says so, as does the rewind that takes it up. Elsewhere, and of an undo, nothing tells it. Ask
people to stop first where a change of theirs must not be lost.

A record deleted since that the recycle bin no longer gives back is made again from the
checkpoint, with a new Id, once --accept-recreate says so: the lookups the checkpoint holds that
named it name the new Id, and undo deletes it again. Salesforce still lists a record emptied from
the bin as deleted, for minutes to hours, and says the bin no longer holds it only as the rewind
asks it back: such a record, with what was to come back with it, is made again then, or left
and named without --accept-recreate.
Of a record made again, a field Salesforce requires that a masking wrote over since is written with
a made-up value, unless --accept-unmask gives back what the checkpoint holds. Where none fits — a
number, a picklist, a lookup — or the field is one you stopped comparing, Salesforce refuses the
record: the dry run counts it, and says what has it made.
A record the checkpoint does not hold that took records of it along when it was deleted since is
brought back for a moment with them, then deleted again with what came back with it.
A custom setting is kept only when --custom-setting names it. A rewind brings a row of one back
only once no other row holds its owner (a hierarchy: the org's default, a profile, a user) or
its name (a list): it deletes the row made since first, then brings the row back with its Id.
A checkpoint holds the files attached to its records, Salesforce Files and classic attachments:
which records each is attached to, its latest version and its size, never its content. A rewind
deletes the files attached to them since, brings back those deleted since with their links,
removes the links added since and puts back those removed since, under new Ids; a file
attached to no record of the checkpoint, a user's own or a library's, is left and counted.
Bringing files back from the recycle bin takes file storage again: a rewind or an undo that would
take more than the org has left is refused before it writes. Without Query All Files, other
users' files that no record of the checkpoint is attached to are not seen.
What a rewind cannot undo: a file deleted since and no longer in the recycle bin, whose body the
checkpoint does not hold, a file given a new version since, which keeps it, a lead converted
since, a contract activated since, a record deleted with a parent created since that Salesforce
does not undelete on its own, or with its parent of an object the checkpoint does not hold
(preview counts them); without View All Data and Modify All Data, a record another user deleted
since, and a record of an object held through what it hangs from that the recycle bin does not
show the user (preview counts them too); a field added since, deleted since, or hidden since from
the user by field-level security, which the preview tells apart and names in an object something
changed in since — in an object nothing changed in, which a rewind writes nothing to, the fields
are not checked, and the preview counts those objects; the values the org computes or keeps
itself (formulas, roll-ups, auto-numbers, created and modified dates); what left the org
(emails, callouts, outbound messages, platform events); metadata; the files of a checkpoint taken
before SandForge 1.70, which holds none. A record the org refuses to put back, or to make again,
is named by rewind, with its words.

JSON (--json), one value on stdout:
  list               [{id, name, org, organizationId, takenAt, records, bytes, expiresAt,
                       expiresSoon, binReachSince, lastRewind?, valid, why?, refreshedAt?,
                       replayWith?}]
                     (name, org, takenAt, records and bytes are null for a damaged checkpoint;
                     expiresAt is null for one kept until deleted; replayWith, of one that no
                     longer rewinds its org, the dry run of its replay)
  take               {checkpoint, requests?, estimate}: the checkpoint as kept (its
                     checkpoint.json; files?, {documents, links, anchored, readByIds?}, for one
                     that holds files); requests, {total, byPhase}, the API requests the take sent
                     the org, SOAP calls among them; estimate, what it said before reading a record
  take --estimate    {mode, objects, leftOut, estimate, refusal?, files?, customSettings?}:
                     estimate.requestsByPhase splits the requests over a take's phases as
                     requests.byPhase does: guard, scope, start, counts, bin, snapshot, stability;
                     files, {held, queryAllFiles, addedToPicked}; customSettings, every custom
                     setting of the org, kept or not, [{objectApiName, label, kind?, records?}],
                     kind hierarchy or list, and objects[].customSetting for one kept; {mode,
                     refusal} for a take refused before its scope is read (a production org, a
                     user without the permissions)
  preview            {checkpoint: {id, name, takenAt, org}, toDelete, toGiveBack, toBringBack,
                      toRecreate, carriers, differs, diff, estimate, automation?, emails?,
                      emailsUncounted?, deliverability?, refusal?}: carriers, the records
                     brought back for a moment and deleted again, in none of the other numbers;
                     diff, estimate
                     and automation as the extension answers them; refusal, the first a rewind
                     given no flag would meet now, of those its lines name with what lifts
                     each, as rewind --dry-run lists them: the extension's own (the org's lock,
                     a run writing, the day's API requests or emails, file storage), then an
                     acceptance it needs (NO_UNDO, RECREATE, UNSEEN, AUTOMATION,
                     EMAILS_DELIVERED, in that order); emails, one per daily limit its writes send
                     against: {limit, emails, verdict, remaining?, max?, alertsCounted?,
                     objects: [{objectApiName, write, records, perRecord, sentBy}]};
                     emailsUncounted, what sends emails as it writes that could not be read — a
                     flow whose definition was refused, or a managed package hides — its
                     emails not counted, which --accept-automation covers; deliverability,
                     when something that still runs may send an email: {reading: {level: all
                     or withheld} or {unread}, senders: [{objectApiName, kind, name, why}]},
                     which --accept-emails answers for all and unread;
                     diff.objects[].schemaDrift, of an object whose fields changed since:
                     {removed, added, changed, hidden?, uncertain?: {fields, reason?}}, removed
                     the custom fields deleted since, hidden those field-level security hides
                     from the user, uncertain those the org would not say which of;
                     diff.described, {first, later}, the objects it described again, asked
                     whether their fields changed since the take: first those something moved
                     in, later those nothing moved in that hold fewer records than the
                     checkpoint; diff.fieldsNotChecked, the objects nothing changed in whose
                     fields it did not describe: a rewind writes nothing there, and a field
                     deleted or hidden since in one of them is not known; diff.files,
                     for a checkpoint that holds files: {unlink, relink, updateLinks,
                     outsideAdded, outsideDeleted, storage: {bringBack, remaining?, undo},
                     blindSpot?}, the links to remove, put back and give their sharing back, the
                     files left, and file storage in bytes; diff.access, {kind, requests?}, org
                     for a user with View All Data and Modify All Data, perObject for one read
                     object by object, with the API requests that read; diff.unseen, read
                     object by object: [{objectApiName, children, records}], of the records to
                     delete of an object, the objects whose records their delete takes along
                     out of the user's sight; diff.objects[].platformRows, [{objectApiName,
                     count, parents}], of the records to delete, the posts of their creation and
                     changes no one answered, and the reports of the org's duplicate rules, which
                     go with them and need no --accept-outside; with --object, objects, the
                     objects named, and selection, {objects, acts: [{objectApiName, picked, toDelete, withParent?,
                     toGiveBack, toBringBack, toRecreate}], left: [{objectApiName, reason,
                     count}], needs: [{objectApiName, records}], undoCannot}, what a rewind of
                     them alone would do and leave — withParent, of toDelete, the records that go
                     with a record it deletes, of an object named or not; reason
                     needsUnpickedParent, heldByUnpicked, outsideNotAccepted, holdsLeft,
                     contactKept or keyTaken — and the objects to add; the numbers, differs and
                     estimate are then the rewind's of those objects, diff the whole diff; of a
                     checkpoint of picked objects whose records outside it were made since under
                     records a rewind would delete, kept: [{objectApiName, reason, count}], what
                     a rewind without --accept-outside keeps for them — reason
                     outsideNotAccepted, holdsLeft or contactKept —, the numbers then those of
                     what it writes, differs the whole diff's (preview previews that rewind)
  rewind --dry-run   as preview, with wouldBeRefused: ["refused (CODE): message"] and
                     wouldBeRefusedCodes: ["CODE"], one for each refusal a rewind with these
                     flags would meet, in order; asked to mute, emails and deliverability are
                     of what still runs, with mutedAutomation and mutePlan
  rewind             {checkpoint: {id, name, takenAt, org}, rewindId, status, deleted, givenBack,
                      broughtBack, recreated (each {planned, done, left}), cannotUndo: [{object,
                      reason, count}], carriers?: [{object, count}], draftsLeft?: [{object,
                      count, ids}], undo?: {until, cannot: [{object, count, reason?}]}, verify:
                      {differences, stable, passes, notCompared}, residual: [{object, reason,
                      by?, byName?, count, message?}], writtenOver?: [{object, by, byName?,
                      count, ids}], historyUnread?: [object], unread: [{object, reason}],
                      objects: [{object, deleted, givenBack, broughtBack, refused}],
                      apiRequests: {used, leftToday}, result}:
                     status success, partial, unstable, failure or cancelled; result as the
                     extension answers it; undo.cannot's reason deletedBeforeParent: deleted
                     before a record they point at, which the rewind deleted next; carriers, of
                     what it brought back and deleted, the records brought back for a moment;
                     draftsLeft, of a rewind stopped part way, the orders and contracts it made
                     again as drafts and had not given their status back yet, by their new Ids;
                     writtenOver, what someone changed in the second before the rewind wrote the
                     record, as its field history tells; historyUnread, the objects whose field
                     history was not read, or not for every record updated: the rewind was
                     stopped first, takes up one that was, or the org refused the read;
                     files?: {unlinked, relinked, linksUpdated, linksRefused}, the links between
                     files and records it wrote, when it wrote one; maskingsTold?, a sentence
                     for each masking sandforge dataops left stopped that masks again, once
                     resumed, records this rewind put back; with --object, limitedTo,
                     the objects named, and notRewound, {objects, records}, the objects not
                     named that still differ and their records that do, which the status
                     does not count
  undo               as rewind, without recreated, cannotUndo, carriers, draftsLeft and undo,
                     with carriedAlone?: [{object, count}], the records sent back to the
                     recycle bin on their own that had gone there with a record the rewind
                     brought back for a moment; of what it kept (keptChanged), keptChangedDuring,
                     what someone else changed while the rewind was still writing; and
                     redatedByAutomation, what it took back that a user it reads as the org's
                     automation changed then, its users named in result.userNames
  delete             {deleted: [id], kept: [id], replaysInPlace?}: replaysInPlace, as replays
                     lists them, those of the checkpoints deleted that left records in their org
  replay             {command, action, dryRun, checkpoint: {id, name, organizationId, takenAt,
                      tier, annex}, target: {alias, organizationId}, choices?, file?, plan?,
                      replay?: {records, owners, recordTypes, notReplayed, filesLeft,
                      lookupsEmptied, refused, fieldsNotInTarget, customSettings?, currencies,
                      standardPricebook?, masked, contactPoints, archivedActivities?,
                      degraded, auditDates, storage?, changedSince?, requests}, result?,
                      removal?, objects?,
                      status?, verdict?, mapping?, refusals?, refusalCodes?, refused?, error?,
                      mutedAutomation?, mutePlan?, checkpointFirst?, removeWith, ended?, exit}:
                     plan, result and removal as a Frozen load and its removal answer them;
                     changedSince, of a checkpoint read before a DataOps masking or erasure of
                     its org, or of an erasure in the org replayed into: {maskedSince?:
                     {fields, at, givenBack?}, erasedSince?: {objects, at}, erasedInTarget?:
                     {objects, at}, refusal?: {code, message}}, refusal until it is accepted;
                     objects, status, verdict and refusals as a Frozen step gives them; error,
                     {code, message}, why a dry run that nothing refused came to no plan
  replays            [{checkpointId, checkpointName?, sourceOrganizationId, takenAt?, target:
                      {organizationId, name?}, choices?, replayedAt?, inPlace, inPlaceByObject,
                      removed?, removeWith}]
  export             {checkpoint: {id, name, takenAt, org}, file, bytes, sha256, records, objects,
                      keyShown}: keyShown, whether a new key was drawn and shown on stderr; never
                     the key itself
  import             {outcome, checkpoint: {id, name, takenAt, org}, records, objects, expiresAt,
                      warnings}: outcome imported, or alreadyKept for the same checkpoint kept here
                     already
  refused or failed  {refusal: {code, message}}; a rewind or an undo refused before it wrote
                     for more than one reason adds wouldBeRefused and wouldBeRefusedCodes, as
                     rewind --dry-run gives them: every refusal, the first among them, each other
                     also on a line of its own, refused (CODE): message
  A bad command line (exit 2) answers {tool, exitCode, refused: {code, message}}, as every
  script's failure it prints no JSON for: refused, not refusal.

replay ends as a Frozen load ends: 0 its dry run said, or the replay done and verified; 1 refused
before it wrote (REPLAY_SAME_ORG, REPLAY_REAL_DATA, REPLAY_COPY_UNKNOWN, REPLAY_TOO_MANY,
REPLAY_NOTHING, a target refused, what it runs or sends unanswered, what DataOps masked or erased
since not accepted: REWIND_PREDATES_ERASURE; with --yes, a sandbox marked Staging without
--accept-staging: STAGING_UNCONFIRMED; with --again, records of the replays before it
someone changed since: REPLACE_LEAVES_RECORDS) or failed; 2 a bad line or a question with no
terminal; 3 done with records refused or left, or its verification PARTIAL.
Exit codes: 0 done (take: every record of its objects is kept; rewind and undo: read again, the
org matches among the objects and fields compared — with --object, among the objects named,
whatever still differs in the others; preview and list answered, rewind --dry-run whose rewind
would go;
delete: every checkpoint named is deleted; export: the file is written; import: the checkpoint is
kept, or was already); 1 refused before it read or wrote, or a rewind --dry-run or a take
--estimate whose rewind or take would be (a production org,
missing permissions, automation without --accept-automation, emails the org delivers or would not
say it withholds without --accept-emails (refusal code EMAILS_DELIVERED), deletions undo could not
bring back without --accept-no-undo, records to make again with new Ids without --accept-recreate,
deletions taking along records the user is not proven to see without --accept-unseen, with --yes a
rewind or an undo that deletes in a sandbox marked Staging without --accept-staging, more than
--max-total records, more records to rewind than --max-records, people working in the org in the
hour before with --refuse-when-active, more API requests or emails than the org
has left today, files to bring back taking more file storage than it has left, a checkpoint of
the org before a refresh or of an expired scratch org, a SandForge run writing to it; an import
of another org's file, with the wrong key, of a file changed since its export), or nothing
done; 2 a bad command line, a --checkpoint name several checkpoints
have, an --object the checkpoint does not hold,
rewind or undo with --yes and no checkpoint named, or a question with no terminal (give
--yes; import's key: --key-env); 3 partial (rewind and undo: records still differ, each said
with why; undo: records someone changed before it wrote them, kept as they made them; with
--fail-on-change, the org differs: records to delete, give back, bring back or make again,
links between files and records to remove, put back or give their sharing back, records the
rewind cannot take back or the checkpoint does not hold although they are dated before it, files
added or deleted since that no record of it is attached to, a field it compares deleted or
hidden since in an object something moved in, an object that could not be read; delete: some
were kept, each said with why); 4 unstable (rewind: someone else changed records during it: left
as they made them, or, in the second before an update, maybe written over and named; undo: someone
else changed records it had given back, before it read them again); 130, 143, 129 Ctrl-C, SIGTERM or
SIGHUP stopped it — run rewind again: it takes up from what still differs, and undo still reaches
the state before it.
```
