# Changelog

All notable changes to SandForge will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.95.1] - 2026-12-29

A rewind leaves what changed while it waited for your answer, a backup stays until you remove it, and Anonymize everything replaces the custom address of a person account.

### Changed

- **CI examples, Automation**: the GitHub Actions they name, and those of the workflow an exported pipeline writes, move to the versions that run on Node 24, where the ones before ran on Node 20. A self-hosted runner has to be recent enough for them. A workflow exported before keeps its own until you export it again.
- **AI**: the Anthropic SDK moves to 1.25, on the same API version.

### Fixed

- **Checkpoints**: `sandforge checkpoint rewind`, a pipeline's Rewind step and the MCP tool leave what their own user changed, created or masked between the preview and the first write, and list it as changed since the preview: exit 3, or 1 when that left nothing to rewind. They undid it, or deleted it, without a word. In the panel, a record the preview did not list is left the same way; one it listed is still given back whole. `sandforge env reset` and `sandforge env destroy --rewind` still read the org again after your answer, held to the number of records you saw.
- **Anonymization**: Anonymize everything replaces the custom address a person account shows from its contact, which kept the real one.
- **Automation**: `sandforge pipeline`, its plan and its dry run too, no longer deletes the backups other commands took more than a day before (since 1.81.0).
- **DataOps**: two VS Code profiles of one machine no longer delete each other's backups a day after they are taken (since 1.50.0).
- **DataOps**: `sandforge backup --list` says when the records of a backup are no longer on this machine.
- **Automation**: the backup of a pipeline's masking is listed before the first record is written, so a run killed midway can be put back.

## [1.95.0] - 2026-12-24

Anonymize everything goes further: the names of other people in a text, more fields, more languages, and every way to run it. A masking writes over nothing it holds no copy of, and removing a clone keeps what a colleague changed while it was still writing. A script, a CI job or an AI agent that runs SandForge: read [what changes for it](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/upgrading.md#to-1950).

### Added

- **Environments**: `anonymize: { everything: true }`, on a resource or the whole file, and `mask: { everything: true }` on a replay.
- **MCP**: `checkpoint_replay` takes `anonymizeEverything: true`, as the clones do, and its answer says what stays.
- **Automation**: `SANDFORGE_ANONYMIZATION=everything` reaches the Sync steps of `sandforge pipeline`.
- **Forge, Sync**: a run says how many people and companies it read its texts for, and the names it could not look for.
- **Command line**: `--json` keys `keptChangedDuring` and `redatedByAutomation` on a removal, `notInSnapshot`, `slices.notReached` and `slices.lateNotCounted` on a masking and its verification, `namesInTexts` on a clone and a Sync, `personalDataLeft` on `env apply`.

### Changed

- **Forge**: Anonymize everything writes, in a text that names someone else of the clone or the company of its account, the made-up name their record holds.
- **Forge**: Anonymize everything covers full names in your own fields, quotes, returns, messaging users, birthdates in five more languages, the address and geolocation fields you added, websites, D-U-N-S numbers, and a phone typed as it is dialled at home. Product and campaign names stay.
- **Sync, DataOps, Autopilot, Checkpoints, Frozen Dataset**: the same fields, from the same rule. The first delta Sync that anonymizes after this update reads each object whole once, and says so.
- **Sync**: a Sync that anonymizes writes, in a text that names someone else of its records or the company of its account, the pseudonym their record holds.
- **Forge, Sync**: a run that could not read some of those names asks again, then ends partial and names the objects.
- **Automation**: a pipeline run in VS Code follows `sandforge.anonymization.mode`, as the Sync page does; Simulate and the step say which mode.
- **Environments**: a plan says the mode of each resource and what stays; an apply ends in exit 3 while records written in a lower mode stay, and names the way to take them back.
- **Forge**: removing a clone names the user it reads as the target's automation, how many records they changed, and how to keep one.
- **DataOps, Autopilot, Sync**: the template, the framework and the box that anonymize everything are named Recognized personal fields, and say what stays: a field SandForge does not recognize keeps its value, as the attestation says too.
- **Forge**: the live preview marks the personal fields a clone recognizes, and says how many it replaces and how many it copies as they are.

### Fixed

- **Forge**: removing a clone keeps a record a colleague changed while the clone was still writing, and a second removal keeps what the first one kept.
- **Forge**: the results count the personal fields the run replaced, and none where Anonymize PII was off.
- **DataOps**: the personal data inventory says in words, in six languages, what a company's name or identifier, a website or a free text is.
- **Forge**: Verify the values counts a real name a run wrote in a text, and no longer the made-up name it wrote itself.
- **Automation**: a Sync step says why it read an object whole: other anonymization rules or salt, a changed filter, a removal.
- **Forge**: a lead's street is anonymized in both modes, as a contact's mailing street is; a birthdate or a website the target requires is made up, where the org refused the record.
- **Anonymization**: an email between angle brackets, as in a forwarded message, is replaced; it was taken for a tag.
- **DataOps**: a masking leaves a record its snapshot holds no copy of, counts it and ends partial, exit 3; the next run masks it. A resume holds to the snapshot of the run it carries on.
- **DataOps**: verifying a masking says Incomplete for the records its run left, a snapshot that lost a file, or a run or a set of slices stopped short, never No value left.
- **DataOps**: a masking in slices whose last count the org refuses ends partial, and its resume counts and masks what came meanwhile; one whose slice lost its backup stops before it writes, and the page says to abandon it.
- **Checkpoints**: a rewind, its undo and a replay ask before they bring back a person account's email masked through its contact.
- **Command line**: a value of `SANDFORGE_ANONYMIZATION` it does not know is refused, exit 2, where the run went in the standard mode.
- **AI**: a failed call says what happened and what to do next, in six languages, and the assistant answers the question asked without introducing itself each time.
- **Interface**: a confirmation taller than a low window opens at its title.

## [1.94.1] - 2026-12-24

A module that sent you to Settings or Organizations comes back when you open it again, and Settings follows an AI key changed in another tab. The libraries of the AI and of the panel move up a major version.

### Changed

- **AI**: the Anthropic SDK moves to 1.24, on the API version of 21 October 2026. The key now travels as `Authorization: Bearer`: a gateway of yours that reads `x-api-key` has to follow.
- **Panel**: React Flow 13, i18next 27 and Motion 15; the animation engine loads after the first paint.

### Fixed

- **AI, Navigation**: a module that sent you to Settings for the AI key, or to Organizations for an org, comes back when you open it again; its tab stayed there until closed.
- **Settings**: a Settings page left open follows an AI key saved, switched off or removed in another tab.
- **Automation, Sync**: a schedule on a day its month never has, such as 31 February, says no date matches it, not that the expression is wrong.

## [1.94.0] - 2026-12-24

Open SandForge from a link, read which personal data a clone copies as it is, and take back a clone without losing what a colleague changed. A script, a CI job or an AI agent that runs SandForge: read [what changes for it](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/upgrading.md) first.

### Added

- **Links**: `vscode://StephaneBerthoz.sandforge/<page>` opens SandForge on that page, from a guide, a ticket or a post, and does nothing more.
- **Seed**: Copy link, on each built-in template, copies an address that opens its confirmation; nothing is written before Start seeding.
- **AI agent**: `anonymizeEverything: true` has an agent's clone replace account names, most addresses and what it finds in texts too.
- **AI agent**: a dry run names the personal fields it recognizes and would copy as they are, and has the agent ask you first.
- **Environments**: a `replay` resource takes `accept: { unmask: true, erased: true }`.
- **Command line and MCP**: `--accept-unmask` and `--accept-erased` on `checkpoint undo` and `replay`, also for an agent; `clone --json` keys `personalFieldsCopied`, `keptRedated`, `takenUnderKept`.

### Changed

- **Checkpoints**: undoing a rewind or replaying a checkpoint is refused, `REWIND_PREDATES_ERASURE`, when it would bring back what DataOps masked or erased since, until you accept it.
- **Checkpoints**: a rewind leaves in the recycle bin what was deleted before a field you stopped comparing was masked, and ends partial, exit 3: a Rewind step then needs a newer checkpoint.
- **Forge**: removing a clone keeps, and says, the records the org dated anew while it was stopped; `--include-changed` takes them. Resuming one counts more API requests.
- **Sync**: the estimate counts apart the requests a duplicate rule may cost, and a record linked to one the same run created has its own count, `linkedToCreated`.
- **MCP**: `SANDFORGE_ANONYMIZATION=everything` holds for every clone an agent makes, and a value it does not know stops the server.
- **Extension**: 240 kB lighter to download.

### Fixed

- **Forge**: removing a clone keeps the contact a colleague made as it ran and what someone changed while it was resumed or since it was cut, and takes what a call cut short had still written.
- **Forge**: the preview of a removal counts what it will keep and what a call cut short wrote; both say how many records go from under those kept, such as the lines of an order in Draft.
- **Forge, Environments, Settings**: a clone says what it anonymizes and what stays as it is, and no longer promises every personal field.
- **Sync**: a record a duplicate rule refused goes again alone and is linked to its match; after a refresh, a sync warns of the personal values the target keeps.
- **Anonymization**: with everything anonymized, and in a Sync that anonymizes, the subject of a task or an event is read for emails and phone numbers.
- **Checkpoints**: a masking or an erasure stopped on its way is known to a rewind, and one a restore took back whole no longer holds it.
- **Frozen Dataset**: Verify reads Not fully checked, not Passed, when a check could not be made.
- **Environments, CI**: an apply names each field a `forge` resource left empty, and the scratch org recipe skips pull requests from forks.
- **MCP**: a clone, a seed or a sync that left records tells the agent partial, where it said done.
- **Navigation**: Home opens from a panel that has shown only its own page.

## [1.93.0] - 2026-12-23

Take back in one go a clone you stopped and resumed, save a record as an Apex test class, and see what will not go before a run starts. A script or a CI job that runs SandForge: read [what changes for it](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/upgrading.md) first.

### Added

- **Forge**: Save as an Apex test class writes the class that creates a record and what its clone takes, personal fields anonymized, the values to read before a commit named.
- **Seed**: the CSV check names the required fields no column fills and the values given twice to a unique field.
- **Seed**: template and scenario results offer Verify what this run wrote.
- **Sync, Seed**: results of a sync or a copy open on one sentence, then the refusals by reason and the next steps.
- **Sync**: the Quick Sync estimate names the fields the target does not take.
- **Sync**: results count the records that held other values in the target, and a simulation says when the same sync is running.
- **SFDMU Import**: an export matched on `RecordType.DeveloperName` keeps that key.
- **Autopilot**: a dry run counts the records the target would refuse for a required parent the run leaves out.
- **Command line and MCP**: `clone --as-apex <folder>`; a verdict and the line to run at the end of the dry runs of `cleanup`, `empty`, `users`, `frozen load` and `checkpoint rewind`; `audit --left --sas-dir` for the replays of a checkpoint kept with `--store`; `--json` keys `conflictsSettled`, `runningNow`, `sentAgainAlone`.

### Changed

- **Command line**: a session that has ended is refused as `SESSION_REFUSED`, exit 1. `-h` of `seed`, `clone`, `sync`, `autopilot` and `dataops` prints a short help. `--org`, `--config`, `--template`, `--audit`, `--restore` or `--sweep-user` given two values exits 2.
- **Forge**: a clone whose target has no API requests left stops, exit 1, not 3: `--resume` writes the rest. `--verify --values` exits 0 when only a field the target lacks is missing.
- **Forge**: `--map` onto a field the object already has writes the mapped value over it, and `--upsert` matches on a text External ID before a number.
- **Forge, Sync, Seed, Frozen Dataset**: `--sweep-late` is refused, exit 3, when a restore, a rewind, an Autopilot copy or a Frozen load may have written in the meantime.
- **Sync**: a record without its External ID is held back alone, `MATCH_KEY_EMPTY`. A weekly schedule saved without a day no longer runs: pick one.
- **Seed**: under `--json`, remarks on how an object was written move from `errors` to `notes`, and no longer make a run `partial`.
- **Compare, Environments**: `compare --op drift --fail-on-drift` sets the orgs' names aside, and `env plan --fail-on-drift` exits 3 when what the org holds could not be read.
- **DataOps**: `anonymize --dry-run` exits 1 on an encrypted field the run would refuse. Redact leaves an amount beside its currency, and `Unknown` or `N/A` typed for a name.
- **Launcher, Home**: with a Dev Hub alone, they ask for the sandbox to fill.

### Fixed

- **Forge**: removing a clone that was stopped, then resumed, takes back all it wrote in one go, and a record refused as a duplicate among others is linked to its match.
- **Sync**: after a refresh of the target sandbox, a delta run reads every record again, and a parent account refused once is set by the next run.
- **Seed**: CSV Upload says why an empty file goes no further, and generated data takes only active picklist values.
- **DataOps**: resuming a masking masks again the records a restore or a rewind put back meanwhile, and a full disk no longer spoils a backup.
- **Checkpoints**: a rewind can make an opportunity product again when its unit price is not compared, and an undo no longer depends on your machine's clock.
- **Frozen Dataset**: a dataset in several currencies loads into an org that has one, and a reload finds again the records keyed on a price book.
- **Anonymization**: phone numbers with an extension, card numbers split by slashes and the first names of a couple are redacted, and a clone takes a contact's own phone out of its description however it is typed there.
- **Organizations**: Cancel while an org is being read adds no org, and a network failure no longer marks an org as expired.
- **MCP**: answers keep the case and order numbers, dates and counts they took for phone numbers.
- **VS Code panel**: secondary buttons show under the Dark 2026 and Dark Modern themes.

## [1.92.0] - 2026-12-23

Fill your first org in two clicks, read what a run did in one sentence, and run an SFDMU export with its own keys. A script or a CI job that runs SandForge: read [what changes for it](https://github.com/StephaneBerthoz/sandforge/blob/master/docs/upgrading.md) first.

### Added

- **Launcher**: with no org yet, Import and fill brings in the scratch org or Developer Edition of your CLI and opens Seed on it.
- **Organizations**: Cancel sign-in frees a stuck browser login, Check again finds a CLI just installed, a failure says what to check.
- **Forge, Seed**: results open on one sentence, what was written and what failed, then the refusals, the record to open and the next steps.
- **SFDMU Import**: an export keeps each object's key, one to three fields or a parent's, and names what Sync leaves out.
- **Seed, Frozen Dataset**: a CSV import, a load or a replay a trigger's Salesforce limit refused goes again in smaller calls.
- **AI agent**: from Home, add the MCP server to VS Code for GitHub Copilot, or copy a line that holds an agent to the selected org.
- **Command line and MCP**: `sandforge doctor`; `env init`; `sync --sfdmu`; `sync --remove --preview`, over MCP too; `users remove --preview`; `dataops anonymize --abandon <set>`; `audit --left --sas-dir`; `mcp --unattended` and `--write-orgs none`; `anonymize: true` for `clone_record` and `clone_records`; the line to run at the end of a dry run; `--json` keys `wouldCreate`, `leftDraft`, `roots.outsideFilter`, `smallerCalls`.

### Changed

- **Command line and MCP**: a flag given two values, an empty cap, or one org under two names exits 2. `claude -p` denies the MCP tools that always write: add `--unattended`. MCP answers leave out quoted values, emails and phone numbers.
- **Forge**: `clone` exits 1, `NO_ROOTS`, on a record the source lacks or a filter leaves out, and 2, `OBJECT_NAME_UNMATCHED`, on an unknown object.
- **Forge**: a clone takes archived tasks and events, unless `--filter "Task=IsArchived = false"`, and the parents its children need.
- **Forge**: a clone whose target goes away exits 1, not 3: `--resume` writes the rest, but is refused after a `--remove`.
- **Forge**: orders left drafts end `partial`: `--fail-on-partial` exits 3. A user lookup renamed by `--map` goes empty unless owners are kept, `--owners same`.
- **Sync**: a configuration that inserts, or matches on fields, runs once at a time: `SYNC_ALREADY_RUNNING`, exit 1. One that lists an object twice is refused, as is one that anonymizes or filters in Real-Time.
- **Seed**: a template with a regular expression, a From CSV rule or a formula to compute is refused, exit 1: write a mask such as `ABC-####`. `--dry-run` prints `would create`, not `created`.
- **Frozen Dataset**: exit 1 on a working folder in any git repository, `SAS_PATH_REFUSED`, a selection of another org, `SELECTION_OF_ANOTHER_SOURCE`, a dataset short of files, `DATASET_INCOMPLETE`, or a reload that would empty a lookup, `REPLACE_LEAVES_RECORDS`.
- **DataOps**: masking takes archived tasks and events, GDPR Complete fax numbers and coordinates too. `anonymize` exits 1 if its rules file changed while a set is open, or on an encrypted field its user reads masked.
- **Compare**: `--fail-on-drift` exits 3 on a setting that differs under `--op drift` and on components left unread, and 2 beside permissions, snapshots or `--validate` alone.
- **Autopilot, Automation**: an object the source will not describe or count stops the run, exit 1; `--batch-size` now applies, 1 to 200; a Sync step with retries is refused: set them to 0.
- **Reports**: `audit --left` exits 3, not 0, while a run is at work or something could not be read, and 1 for a replay left. A Sync run's line ends on `--preview`: drop it to remove.
- **Environments**: an apply or a users run that wrote, then failed, exits 3, not 1. Over MCP, production data kept as read is refused, `REAL_DATA_NOT_ALLOWED`.
- **Marketplace**: the extension is listed as SandForge: Salesforce Sandbox Test Data & Seeding; its identifier is the same.
- **GitHub release**: the package is named `sandforge.vsix`, no longer `release-<version>.vsix`.

### Fixed

- **Forge**: Retry gives back the lookups, statuses and files a first run left out, and a removal keeps a record a colleague added to.
- **Sync**: a contact moved to another account no longer goes with the deleted one, and Quick Sync no longer guesses look-alike fields.
- **Seed**: CSV Upload takes numbers, dates and checkboxes, and a copy from another org writes person accounts and product lines.
- **DataOps**: a restore puts back leads, opportunities and tasks, and undoing an emptying gives orders their status back.
- **Checkpoints**: a rewind puts back product lines, and an undo the org refused in part stays offered.
- **Frozen Dataset**: a value already as general as its rule no longer refuses an extraction, and a reload never merges two records.
- **Anonymization**: numbers typed with no-break spaces are redacted, and a fully anonymized clone no longer loses its accounts where the target has no person accounts.

### Security

- **Connections**: a failed identity check no longer prints the access token, and Windows never runs an `sf.cmd` of the current folder.

## [1.91.0] - 2026-12-14

A killed run's call is named before it goes, a parent is never linked to another person's record, and Sync sets the lookups a stopped run left empty.

### Added

- **Sync**: results, History and the command line say per object the lookups an earlier run left empty that a run set or still owes, and why.
- **Frozen Dataset**: the removal card names the call a killed load stopped during, ticks Sweep first to settle it, and says whether it did.
- **Autopilot**: a dry run names the lookups a table cut to its first records will leave empty, and how many at most.
- **DataOps**: a resumed masking says how many rows read back by Id already held what the stopped call sent; its dry run says the same.
- **Command line and MCP**: `frozen remove --accept-unread-call`; `--json` keys `lookupsFromEarlierRuns`, `lookupsOutsideRun`, `writeGate.sourceRequestsRead.lookups`, `alreadyMasked`, `otherLoadCalls`, `result.stopped`, a Frozen removal's `inFlightCall.settled`; codes `RUN_FILE_UNWRITTEN`, `FROZEN_EARLIER_LOAD_OPEN`, `PARENT_WRITTEN_AFTER`; `audit --left` and `runs_left` pass a saved Sync run's `--store`.

### Changed

- **Seed, Sync**: a line the run's file cannot take stops the run before its call: `RUN_FILE_UNWRITTEN`, `partial` or `failure`; refused, exit 1, if no call went.
- **Seed, Sync**: `--remove --accept-unread-call` alone settles a call in production, exit 0, or 3 if something is left, where `PRODUCTION_TARGET` exited 1.
- **Sync, Autopilot**: a run that cannot set a lookup, one an earlier Sync run owed or one Autopilot emptied, ends `partial`: `--fail-on-partial` exits 3.
- **Forge, Sync**: a short text replaces a first name only beside the last name or alone in its field; a pre-1.91.0 Sync delta reads each object whole once.
- **Forge**: a parent refused as a duplicate on a value the run wrote, drawn phones included, fails, `partial`: `--exclude` or `--keep-contact-points` links it.
- **Forge**: `clone` refuses one alias as `--source` and `--target`, exit 2, and a target it cannot type with `ORG_UNTYPED`, exit 1, not a stack trace.
- **Frozen Dataset**: a load is refused, exit 1, `FROZEN_EARLIER_LOAD_OPEN`, while an earlier load of its sas holds a killed call: `remove --sweep` settles it.
- **Seed**: how a limit made a seed cut its calls moves from `objectResults[].errors` to `objectResults[].notes` under `--json`.
- **Reports**: `audit --left` lists the open call of a Frozen load killed at its first call or taken back whole and exits 1, where it exited 0.
- **Environments**: a forge resource from production whose `anonymize` names `fields` is refused: leave them out; `anonymize: { rules: {} }` now passes.
- **DataOps**: `anonymize --restore` into production is refused `PRODUCTION_TARGET`, exit 1; `--resume` after a newer run, `NOTHING_TO_RESUME`: run without it.

### Fixed

- **Seed, Sync**: a call that creates waits for its line on disk: a run killed mid-call names it, and no later Sync run copies it twice.
- **Sync**: the next run sets the cycle lookups a stopped run left empty, never over a value; a Real-Time stop during a reconnect holds.
- **Forge**: a whole-table clone writes accounts before their contacts' relations; its dry run and resume hold back what the run does.
- **Forge, Sync**: a short text no longer keeps a card typed with mixed separators or before a date, and keeps more placeholders, such as N/C.
- **Forge, Seed, Sync**: a sweep no longer deletes a run's own tracked changes as automation's, and a failed sweep settles no call.
- **Frozen Dataset**: a sweep after a killed load's removal is no longer refused as undated, and it reaches a minute past the load's call.
- **DataOps**: a resume carries on only the last run that wrote, and a run in slices resumes from the write it was killed during.
- **Autopilot**: a run says each lookup it emptied, and a record type's reason no longer offers a mapping Autopilot does not have.

## [1.90.0] - 2026-12-13

A stopped run is never copied twice nor forgotten, a clone from production anonymizes by default, and refusals answer with a code.

### Added

- **Forge**: a clone of a record, a query or tables from a production org anonymizes its personal data, Anonymize PII ticked, and says why.
- **Forge**: Review's Gaps and the results name a relation held back because its contact has no account in the target, and what to add.
- **Sync**: the page offers the removal of a run stopped during a call, Sweep first ticked, and says what became of the call.
- **Autopilot**: a dry run names the records a closed record type holds back, and a run each lookup it left empty, with what takes it in.
- **Reports**: In this org shows the call a run stopped during and each Bulk API job left unanswered, with what settles each.
- **Panel**: module pages open on the launcher's name and phrase; What's New shows the newest release since yours, five highlights at most.
- **Command line and MCP**: `--accept-unread-job` and `--accept-unread-call` for `seed` and `sync --remove`; `clone --no-anonymize` at every depth; `dataops anonymize --resume --dry-run`; `mcp --help` exit codes; `--json` keys `jobsUnanswered`, `jobsSettled`, `inFlightCall.broke`, `unrecordedCalls`, `recordTypesHeldBack`, `shortTexts`, a removal's `apiRequests`; gap `private_contact`.

### Changed

- **Forge**: `clone` of a record, a query or tables from production anonymizes: add `--no-anonymize` to copy it as read, and `--files-as-is` with `--files`.
- **MCP**: `clone_record` and `clone_records` always anonymize a production source and refuse `anonymize: false`; `clone_org_plan` refuses a production target.
- **Forge, Autopilot**: a run that holds back a private contact's relation, or leaves a lookup empty, ends `partial`: `--fail-on-partial` exits 3.
- **Sync**: a configuration's run or dry run exits 1, `SYNC_EARLIER_RUN_OPEN`, while an earlier run keeps a call unsettled: settle it first, as its line says.
- **Seed, Sync**: `--remove` exits 3, `partial`, and `audit --left` 1, while a cut call or a Bulk API job stays unsettled: its line says what settles it.
- **Seed, Sync**: a cut call nothing of the run is left to check stays named until `--remove --accept-unread-call <Object>@<date>` settles it, at your word.
- **Sync**: applying the source to all conflicts says what the target receives, and asks for the target org's name when one of them is a deletion.
- **Sync**: a verification lists short texts under `rewritten[].shortTexts`, no longer `anonymized`; a full run rewrites those 1.89.0 wrote, a delta keeps them.
- **Frozen Dataset**: every step, `status` and `rules` included, refuses a sas inside the repository before making it: `SAS_PATH_REFUSED`, exit 1 (was 0).
- **Command line**: a dry run now exits 1: `clone` or `sync` into an org it cannot type, `clone --depth all` or `dataops anonymize` into production.
- **Command line**: `clone`, `frozen`, `dataops anonymize` and `env` answer a refusal as `refused: {code, message}` under `--json`; `env` says `refused (CODE)`.

### Fixed

- **Forge**: an anonymized unique value never links a row to another person's record, and a pseudonym never equals the value it replaces.
- **Forge, Sync**: a short text keeps a placeholder such as Unknown or N/A as read, and two numbers side by side are not taken for a card.
- **Forge, Sync, Seed**: a person account's own contact and a record's creation post are no longer counted as made by the target's automation.
- **Sync**: a run killed during a call keeps the pairs of each call answered, so the next run of its configuration copies none of them twice.
- **Seed, Sync**: a REST call that broke once out, or went again after a wait, stays named until settled, and a sweep looks where it wrote.
- **Seed**: records a Bulk API job loses to a trigger's Salesforce limit go again through REST in smaller calls; the result says how many.
- **DataOps**: a masking killed outright resumes where it stopped: the rows of its call in flight are read back by Id, never masked twice.
- **Frozen Dataset**: a removal names the call a killed load stopped during, and no longer ends partial on an earlier load it took back whole.
- **Reports**: `audit --left` and In this org list a mute stopped as it assigned its permission set, not a run taken back from a summary.
- **Request counts**: a run counts its requests as the org does, a Tooling request twice and an identity check once, `apiRequests.sent` too.

## [1.89.0] - 2026-12-05

A copy names the fields it left out and masks more personal data, Seed gets past trigger limits and address picklists, an agent keeps to its orgs.

### Added

- **Home, Launcher**: one next step leads: fill the org, take a checkpoint of it before you test, then rewind to it and start again.
- **Organizations**: Import from Salesforce CLI lists orgs to tick, production unticked; the launcher offers Import and fill for a new one.
- **Forge**: Review and the results name each field the target took no value of and why: not there, hidden by field-level security, read only.
- **Forge, Sync, DataOps, Frozen Dataset**: a read without View All Data says what its user cannot see is neither counted nor copied.
- **Anonymization**: a personal field is found by each word of its API name, in five languages; short texts lose IBANs and names typed there.
- **Seed**: a template run that failed offers Report this run: the bug form filled with versions, counts and codes, nothing of the org.
- **Get Started**: each step of the walkthrough ticks on what was done, a checkpoint kept and a run from a terminal among them.
- **Command line and MCP**: `mcp --write-orgs` and `--read-only`; tools `orgs`, `runs_left` and `answer_read`; `audit --left --release-mute`; `-o` and `--target-org`, `empty --whole-org`, `autopilot --dry-run`, `sandforge agents`; `--json` keys `fieldsNotWritten`, `keysAsRead`, `readAs`, `inFlightCall`.

### Changed

- **Command line**: with `--json`, a failure that printed no JSON now answers `{tool, exitCode, refused}` on stdout: read `refused` before the answer's keys.
- **Seed**: `seed --dry-run` types its org: production comes under `wouldBeRefused` (`PRODUCTION_TARGET`), and an org it cannot type is refused, exit 1.
- **Frozen Dataset, Seed, Autopilot**: a read past 50,000 rows stops with `READ_CUT_SHORT` instead of going on with the first rows: filter or split it.
- **Forge**: `clone --upsert --anonymize` lists a personal key written as read under `keysAsRead`, not `anonymizedFields`; a row refused on a written value fails.
- **Anonymization**: a run may mask more fields than before: read `anonymizedFields` of a dry run before a script counts on a field copied as read.
- **MCP**: an answer past 12 kB of text or 16 kB of JSON comes cut, a long list as `{count, first}`: read the rest with `answer_read`.
- **Environments**: `env destroy --json` gives a mask resource's reason once under `steps[].reason`, no longer on each object.
- **Building from source**: `pnpm validate` and `pnpm package` open the bundle in Chromium: run `npx playwright install chromium` in `packages/webview` first.

### Fixed

- **Forge, Checkpoints**: a personal field the org holds unique takes a pseudonym per value, so an anonymized copy never merges people.
- **Seed**: an org with state and country picklists takes a seed's addresses, written by its codes: French and German accounts now pass.
- **Seed, Sync**: a call a target trigger refuses for a Salesforce limit goes again smaller, and the object's result says what it cost.
- **Forge, Sync, DataOps, Frozen Dataset**: a redacted text holds to its field's length, cut at a word, never within an address or a token.
- **Autopilot**: a personal date is emptied under every framework, instead of a made-up token the target refuses.
- **Forge, Seed, Sync**: Verify checks the lookups of records spread from the first a run wrote to its last, not of its first twenty.
- **Removals**: a removal lets its journal's lock go as it exits, and keeps no contact for the direct account relation written with it.
- **Reports**: a clone taken back from its summary is no longer listed as left in In this org.
- **Interface**: under 640 pixels tiles, tabs and wizard steps stay in reach, and a count is grouped in your language wherever it shows.

### Security

- **Secrets**: an access token, an Authorization header, an SFDX auth URL or an API key no longer leaves through a log, an MCP answer or an sf error; Frozen's sas is its owner's alone; eleven dependency advisories closed.

## [1.88.0] - 2026-12-04

Every module reads back what it did: Seed verifies its runs, Sync finds records by their fields, a run says what the org did after it, and Reports lists what SandForge left in each org.

### Added

- **Seed**: Verify what this run wrote reads a seed back, from its results, History, `sandforge seed --verify` and `env apply`: each record and its lookups.
- **Sync**: an update or an upsert matches the target's records on up to three of its fields when the orgs share no Id; `sandforge sync --match Object=Field`.
- **Reports**: In this org lists what SandForge left in the selected org, each run with its take-back line; `sandforge audit --left` too.
- **Seed, Sync, Forge**: a real command-line run says what the target's automation made tied to its records and the Apex jobs it queued; the audit trail keeps it.
- **Frozen Dataset**: Export and Import configuration, without this machine's folders; results copy the `sandforge frozen load` line and a resource pinned by digest.
- **Forge**: Export choices… writes Review's choices of a whole-org clone for `--config`; its copied line carries the sample, owners and assignment rules.

### Changed

- **Forge**: `--owners same` on whole tables and the whole org keeps a queue by its name and a user by their username, not only by Id.
- **Sync**: a delta that starts anonymizing, or changes salt, reads each object whole once; a delta read starts five minutes before the last read, at the latest.
- **Sync**: a run that anonymizes and copies files is refused until the files are accepted as they are: a box, `files.acceptedAsIs` or `--files-as-is`.
- **Copied command lines**: an org with no alias of its own is `<alias>`, never your login, with the `sf alias set` line that gives it one.
- **Command line**: under sf, `-o` names the org of a frozen step and of `clone` or `sync --remove`.
- **Environments**: a seed resource is verified once its run ends, as a forge resource is: a short verdict leaves it partial, an unstable one exits 4.
- **Environments**: `--json` gives a step's short reason under `steps[].reason` and a masking's snapshot under `steps[].snapshot`, no longer under its first object.

### Fixed

- **Forge**: a run copied as a line or a sandforge.yaml resource replays it as it went: its anonymization mode, and `--anonymize` for a whole org.
- **Forge**: Verify the values compares a field `--map` renamed and a parent read outside the graph, and counts a number already fictional as masked.
- **Forge**: a clone refuses to start from a profile, a permission set or any record no clone writes, before reading it, and says what to start from.
- **Sync**: Verify counts no email or phone key the run matched on as reachable; the panel says Partial as the command line does.
- **Sync**: a run refused for its files names its code in `--json` and on its line; a configuration saved without an id is given one.
- **Sync, Seed**: `sync --verify` and `seed --verify` add their verification to the audit trail, counts only, as the panel's Verify does.
- **Seed**: CSV Upload writes a phone number with no space as a fictional one; Import keeps the file's id, so a teammate's file replaces its template.
- **Frozen Dataset**: the rules draft gives an assistant's name, a web form's company, a custom address part and a birthdate their pseudonym.
- **Frozen Dataset**: Redact takes the record's personal values and record Ids out of a free text, within its field's length; the control checks both.
- **Checkpoint**: a rewind that keeps fields masked leaves in the recycle bin, named, the records deleted before the masking, which would come back unmasked.
- **DataOps**: the offer to delete an org's local copies no longer counts another org's checkpoints kept under the same alias.
- **Back into service**: counts a `sandforge dataops` masking once its snapshot is deleted, and one finished with `--resume`.
- **Users**: a run that takes a permission set back says the license the org took with it, sends no delete of it, and the audit trail counts it apart.
- **Environments**: `verify: true` with nothing to mask ends applied; a masking refused before it writes fails; an apply that stops names what it did not run.
- **Environments**: refusals, plans and `--summary` name no record Id nor login; a plan never cites a snapshot a refused masking did not take.
- **Home and Reports**: Ops and Recent operations count only the runs that wrote, a refreshed sandbox's included; an unreadable trail file is named, never empty.
- **Command line**: `sandforge cleanup` writes its audit entry; a seed or Autopilot run stopped before writing is recorded stopped.
- **Help and pipelines**: Help no longer describes Monitor's Governance panel; a pipeline's Restore or Delete step is refused, saying it runs from DataOps.
- **CI examples**: the after-refresh job accepts no state on the first refresh, from the input a person gives.

## [1.87.0] - 2026-12-03

Each module proves what it wrote and what it left: copies are read back against their source, anonymization reaches Sync, replays and CSV, and the panel's work becomes a file or a command line.

### Added

- **Forge**: Verify the values reads each copy of an anonymized run against its source record, with an attestation that holds no value nor Id.
- **Forge**: `--owners same` keeps the owner the target holds as the same user or queue; Review chooses it, and results count owners kept or given to you.
- **Sync**: Verify what this run wrote, in results, History and `sandforge sync --verify`: records, links, fields the target rewrote, contacts reachable.
- **Sync**: in the mode everything, or ticked per configuration, Sync writes each personal field as a pseudonym that stays the same from run to run.
- **Sync, Seed**: configurations and templates export and import as files, and results copy their `npx sandforge` line and their sandforge.yaml resource.
- **Seed**: Fill opens Generate data on the org's own empty custom objects, ticked; CSV Upload writes emails under .invalid and phones as fictional.
- **Checkpoint**: a masked replay masks what the org classifies and redacts free text where it stands, as a Forge clone does.
- **DataOps**: after an erasure or a verified masking, every copy of the org this machine keeps in clear is listed and can be deleted; `dataops copies` too.
- **Frozen Dataset**: Draft rules from the org writes a rule for each field and a redact for free text; the keeps it proposes are approved one by one.
- **Compare**: Org overview's Data section and `--op data` say what the target lacks of the source's records, and open Forge on an object left empty.
- **Forge, Autopilot, DataOps**: the automation question names what Change Data Capture publishes and the triggers and flows on its events.
- **Back into service**: step 9 and `env audit` name the outbound messages and newer Named Credentials that still call production; a sandbox's Review too.
- **Environments**: a mask resource takes `verify: true` and the handoff note carries its attestation; `env plan --summary` writes the plan in Markdown.
- **Reports**: one audit trail for the panel, the command line, MCP tools and pipelines, each run saying where it started; `sandforge audit` reads it.
- **Users**: a permission set that needs a permission set license gets it assigned first, counted, read back and taken back by remove.
- **Organizations**: a sandbox's badge names its kind, DEV, DEV PRO, PARTIAL or FULL; a copy of production connected alone leads to Back into service.
- **Command line**: `npx sandforge` alone opens on four first steps, each `--help` on three examples; under sf, `-o` is the command's own org flag.
- **MCP and launcher**: `dataops_verify`; `seed_run` takes an Agentforce scenario pack; Use SandForge from your AI agent copies the `claude mcp add` line.

### Changed

- **Checkpoint**: a rewind leaves masked what DataOps masked since its checkpoint, and refuses to bring back a person erased since, unless accepted.
- **Environments**: `env reset` and `destroy --rewind` refuse on a sandbox while people are at work, unless `--accept-people-at-work` is given.
- **Environments**: `sandforge env` relays its scripts' lines with a count for each record Id, and says a refused reset once, in its own words.
- **Home**: Ops (7 days), Recent operations and the launcher's last run read the persisted audit trail; the walkthrough's Fill step waits for a seed.
- **Command line**: the lines a run prints to take it back run `npx -y sandforge@<version>`; the CI examples run the npm package for a Salesforce project.
- **Autopilot**: the compliance report counts the records written, names both orgs, and says it reads nothing back: its SHA-256 is a checksum.

### Fixed

- **Monitor**: one health score, the Org Health Check's, which follows its badges: four OK signals read 100, and the org is never better than its worst.
- **DataOps**: a restore reads back what it wrote and names what the org's automation set again; every delete line `dataops copies` prints runs as printed.
- **Forge**: `sandforge clone` says how many fields it anonymizes per object, and `--json` names them.
- **Frozen Dataset**: Redact takes the record's own names and address out of a free text.
- **Seed**: CSV Upload lists and maps a real org's fields.
- **Users**: a license Salesforce takes back with the last permission set that needed it is said gone already, and the removal ends a success.
- **Back into service**: a Developer or Developer Pro sandbox's masking step says nothing was copied; step 9 lists what it read when part fails.

### Removed

- **Monitor**: Apex Insights, Active Sessions and Governance, whose figures were guessed or never measured; `--op sessions` and `--op apex-insights` exit 2.

## [1.86.0] - 2026-12-02

Masking covers what the org really holds — its classification, free text and field history — proven after the run; a copy names the target's rules before it writes.

### Added

- **Anonymization**: the setting `sandforge.anonymization.mode` asks once, at the first run, whether to anonymize every personal field by default.
- **Anonymization**: Personal data, an erasure in place, Forge and Autopilot treat the fields the org classifies in Setup as personal.
- **DataOps**: the Redact method replaces emails, phones, IBANs, card and social security numbers inside a text and keeps the rest.
- **DataOps**: the GDPR Complete template masks what GDPR Standard leaves: other phones, birthdates, case requesters, redacted descriptions.
- **DataOps**: Masking names the personal fields a template leaves, draws a template from the org, and exports or imports templates.
- **DataOps**: the Every personal field (automatic) template masks each personal field of the objects, its rules drawn from the org.
- **DataOps**: masking and erasing in place say what field history keeps of what they overwrite, and can delete it for good.
- **DataOps**: Verify the masking reads the masked records again and names each value left; its attestation holds no value nor record Id.
- **Autopilot**: Review and `--plan-only` name the target's validation rules that may refuse the inserts, and what lifts each for the run's user.
- **Automation**: an Anonymize step can delete the field history of what it masks and verify the masking, failing on a value left.
- **Command line and MCP**: `sandforge dataops verify` and `templates`, `anonymize --verify` and `--purge-history`, `--anonymize-everything`, `compare --read-budget`.

### Changed

- **Sync, Seed, Forge, Autopilot**: an email or phone a format rule of the target refuses goes again under `.test` or another fictional layout, then without the field.
- **Sync, Seed**: with every personal field anonymized by default, their review says they copy personal data as the source holds it.
- **DataOps**: `sandforge dataops anonymize --rules --dry-run` saves nothing; it says the name a run would save the rules under.
- **Forge**: the panel parses 112 kB less before it paints.
- **Extension**: the package ships the AI SDK's ESM files alone, the ones its import loads, and is about 300 kB lighter.

### Fixed

- **Forge**: a clone mutes and checkpoints only what its rows write, ends a success when nothing is lost, and asks first near the target's API limit.
- **Autopilot**: a run writes no more records than its cap, asks first near either org's API limit, and names the rule that refused a record.
- **Sync, Seed**: a removal whose duplicate set the org refuses ends partial; `sync --remove` frees the storage it took; partitions end at 100 %.
- **Checkpoint**: a rewind takes a contact's relations with it, sets an activated order back to Draft, and its estimate follows what it sends.
- **Frozen Dataset**: a load stopped before its first write writes nothing, and one stopped later says what it wrote per object.
- **Compare**: with no category it runs its other comparisons; a stopped run says what it sent; a deployment left running is audited.
- **Storage gates**: a sync, a restore or a load notes what it writes, and person accounts weigh what their gate weighed.
- **DataOps**: an IBAN needs a valid country, length and check digits, a card number must pass Luhn, and Fake writes a real address on a lead.
- **Command line**: a run stopped by a signal or by the MCP server says what stopped it, and the paths it prints to type are quoted.
- **Local files**: the files that name a run's records, a Sync's links and the command line's Frozen loads are readable by your user alone.

## [1.85.0] - 2026-11-20

Rewinds and removals count what goes with what they delete; storage gates see a run still writing; a lock a trigger met is explained as a lock.

### Added

- **Frozen Dataset**: the report, the Load tab and the command line also say per object the updates and purge deletes sent again for a record lock.

### Changed

- **Mute**: pages that mute as the run starts no longer offer it to a user who can't assign permission sets: a line says why.

### Fixed

- **Checkpoints**: a rewind limited to some objects counts, in its preview, result and undo, the records of the others that go with what it deletes.
- **Checkpoints**: a contact's relation to its own account stays with the contact a rewind keeps, no longer refusing the rewind as one Undo couldn't bring back.
- **Seed, Sync**: a removal deletes the duplicate record sets it left empty while its mute holds, and reads and mutes what fires on them, whoever the run wrote as.
- **Storage gates**: Forge, Seed and Autopilot take off what a run from this machine is still writing to the same org; the question before a first write says so.
- **Storage gates**: a seed stopped by an error notes what it wrote; a gate's brackets no longer count a run and its removal as two runs.
- **Errors**: a record a trigger refused for a lock its update met gets the lock's hint, not "fix that automation", and is grouped apart.
- **Forge**: a run's journal and the files beside it are readable by your user alone; the sweep of old sample plans goes on past one it cannot remove.
- **Command line**: `sandforge compare` says what a validation would create or change; a stop during `--deploy` names the deployment the target goes on with.
- **Command line**: `sandforge checkpoint --help` says a store on Windows is as private as its folder.

## [1.84.1] - 2026-11-20

SandForge no longer opens as every window starts: a click on its icon opens Home, and an update to a new version opens it on What's New.

### Changed

- **SandForge**: a click on its icon opens Home beside the side panel; a window starts with nothing of SandForge open, as before 1.84.0.
- **SandForge**: the first window after an update to a new minor version opens the side panel and Home on What's New; Show What's New turns it off, and the Open on startup setting is gone.

## [1.84.0] - 2026-11-19

SandForge opens on Home; the command line deploys from a comparison; gates count what your last runs wrote and sent; rewinds and removals take the duplicate record sets your org's rules made.

### Added

- **SandForge**: a window opens on the side panel and Home, with What's New after an upgrade; the Open on startup setting turns it off.
- **Seed, Autopilot, Frozen Dataset**: Copy for the target's admin gives the deploy, Read or Create an object needs, as Forge's Review does.
- **Autopilot**: a run whose reads take more of the source's daily API requests than it has left is refused before its first write.
- **Seed**: a seed no longer kept on this machine, its records still in its org, names what it left and a line that lists them for cleanup.
- **Frozen Dataset**: the report, the Load tab and the command line say per object the records sent again for a record lock.
- **Command line and MCP**: `sandforge compare --deploy` deploys as Deploy from Diff does, once the target's alias is typed, never to production; an environment's plan notes a seed after a replay.

### Changed

- **Forge, Seed**: their lists of runs are headed History, as in Sync and Automation; Monitor's Live Operations stops a run with Stop the run.
- **Forge**: parses 45 kB less before it paints; Review's Execute reads Copy the sample once a sample is chosen, and says its reads are an estimate.
- **Mute**: a user who cannot assign permission sets is no longer offered Mute: a line says why.
- **Checkpoints**: a rewind's preview and confirmation say an undo brings the duplicate record sets it deletes back without their items.

### Fixed

- **Forge**: Retry of a sample run writes the same plan again; ALL with a parent filter leaves aside, never fails, records naming a parent outside it.
- **Forge**: the panel's gate counts what a clone sent the target before writing; History takes again the duplicate record sets a removal kept.
- **Forge**: relations the platform writes with the run's records are no longer said already in the target; a dry run counts copies of a unique value linked.
- **Forge**: a sample no longer weighs a price the run replaces; a sample refused for unread storage or its size says so in Review's words, with counts.
- **Storage gates**: Forge, Seed and Autopilot take off what this machine's runs wrote that Salesforce has not counted yet, and the half MB it rounds.
- **Checkpoints**: a rewind deletes the duplicate record sets the rules made of what it deletes, counts what goes with its parent, and prices its mute.
- **Checkpoints**: an undo counts what comes back with its parent; a limited rewind's estimate reads what its removal reads.
- **Seed, Sync, Frozen Dataset**: removing a run reads, names and mutes what fires on the duplicate record sets it deletes, and counts them.
- **Autopilot**: its second pass sends again a record refused for a lock; the Grappe panel reports each wave; Fit to storage bounds the requests.
- **Sync**: the API estimate counts column groups and lookup passes; `sandforge sync` names what the target runs before it writes.
- **Removals**: a record a trigger refused for a lock its update met is sent again, as an `UNABLE_TO_LOCK_ROW`; API refusals say lock resends come on top.
- **Command line**: Ctrl-C under npx prints the summary; Windows lines quote paths cmd.exe reads; `sandforge compare` marks what only the source holds `+`.
- **Back into service, Compare, Cleanup**: the handoff note says a users run taken back; Compare reads at 4.5:1 outside VS Code; a greyed Delete says why.
- **Local files**: sample and root plans go once a day old as SandForge opens; the docs say what "your user alone" means on Windows.

## [1.83.0] - 2026-11-18

After a sandbox refresh, Back into service brings it back step by step from the panel; the launcher groups modules by what they are for, and every page's menus were reworked.

### Added

- **Back into service**: a page lists the ten steps after a sandbox refresh, each with its status, what it runs, and Skip or Mark as done.
- **Back into service**: sets testers up after a simulation of the same list, asking at each run to let Salesforce email those people.
- **Back into service**: reads deliverability, scheduled jobs and endpoints naming production; opens masking, the replay and the frozen load ready.
- **Back into service**: keeps the testers' list per sandbox as users.json, writes a handoff note, and leads the launcher, Home, Monitor and Help.
- **Checkpoints**: a checkpoint replays into a sandbox marked Staging once its name is typed under the simulation; masking stays as before.
- **Monitor**: an org picker in the header; a sandbox refreshed this week leads with Bring back into service and Automate after each refresh.
- **Help**: each module's section opens its page; After a sandbox refresh and Safety come first.
- **Settings**: Share setup imports an export from a file; Diagnostics opens the SandForge log.

### Changed

- **Launcher**: modules sit in five groups by what they are for, none folded; Advanced, the counters and Open Full UI are gone; Home beside the mark.
- **Launcher, Home**: the hero follows the org: back into service after a refresh, reconnect, the sandbox to add when production alone is connected.
- **Home**: lists every module in the launcher's five groups; the KPI row keeps the week's runs and Org health; the tour no longer asks what is done.
- **DataOps**: opens on Masking, tabs in the order of the work; one list of backups; Quality joins Cleanup's scan; Emptying is a tab of its own.
- **Sync**: Saved lists configurations first, opens one on Simulate & run, deletes one after asking; Mapping and Transforms are one Fields step.
- **SFDMU Import**: Migration is named SFDMU Import, still found as Migration in the palette.
- **Compare**: three tabs, Differences, Deploy from Diff and Org overview, which reads objects, permissions and settings with no comparison.
- **Automation**: Dry run is Simulate; Triggers and Scheduler are one Start tab; Marketplace is Templates, the second tab.
- **Forge**: shows a run's steps; Continue to Review; results open on Next steps; one Personal data row on Review; Rehearse renamed in French and German.
- **Seed, Autopilot**: one button writes on the copy preview and the review; Seed's steps read Objects, Fields, Options, Run.
- **Frozen Dataset**: opens on Load once a dataset is frozen, picks its source org on Extract, and says Simulate and Verify.
- **Checkpoints**: Replay into an org…; one Keep per row, Delete under More; the take offers Before refresh and Testers' start.
- **Reports**: no Analytics tab; four figures above the tabs; See in Reports from Sync's and Automation's History.
- **Organizations, Settings**: Username / Password joins More methods; the current org says so; Settings is one page.
- **Grappe**: the page is retired; a large run's progress by partition shows in the run screens of Seed, Sync and Autopilot.
- **Command line and MCP**: `sandforge users plan --json` names the automation that would fire; `sandforge checkpoint replay`'s help no longer claims a Staging refusal.

### Fixed

- **Launcher**: production orgs alone or every session ended no longer get a Forge that could only refuse.
- **Forge**: a run stopped says it was stopped, in its log and its notice, no longer aborted or cancelled.
- **Seed**: the Options step no longer shows a progress bar at 0 %, and the title no longer repeats the Generate data card.
- **Compare, Frozen Dataset**: when the orgs were read and when a dataset was frozen are dates in your language, not raw timestamps.
- **Organizations**: the disconnect question names the Staging mark it deletes; French says Préproduction for the mark.

## [1.82.0] - 2026-11-18

A refreshed sandbox goes back to its testers in one apply: users, masked records, a replayed checkpoint, an audit; and SandForge is an sf plugin.

### Added

- **Environments**: a users resource, or `sandforge users`, hands users back: addresses asked back, activation, freeze, profile, access.
- **Environments**: a replay resource replays a checkpoint taken before the refresh, by id, by name or from an exported file.
- **Environments**: a sandbox is listed or protected by its My Domain, its former state set aside; not yet proven on a refreshed sandbox.
- **Environments**: `env audit` reads deliverability, scheduled jobs against those before the refresh, and endpoints naming production.
- **Environments**: an apply writes a handoff note: what each user and resource got, the starting point, and what is left to do, in order.
- **Command line**: `sf plugins install sandforge` runs the scripts in sf as `sf sandforge <command>`, never on sf's default org.
- **Command line**: `sf sandforge:hardis-commands` gives sfdx-hardis a SandForge menu of four read-only entries that reach no org.
- **CI examples**: two jobs, before and after a sandbox refresh, run from the npm package.
- **Command line and MCP**: `sandforge users`, `sandforge-users`, `env audit`, `--save`, `--fail-on-findings`, `--handoff`, `--accept-user-emails`; MCP `env_audit`, `acceptUserEmails`.

### Changed

- **Checkpoints**: `sandforge checkpoint replay` exits 3, partial, where it exited 0, when it refused records before writing the others: check what gates on it.
- **Environments**: 1.81 reads a state 1.82 wrote as damaged, and its `state recover` sets it aside: stay on 1.82 where it applied, CI caches included.

### Fixed

- **Sync, Seed**: a removal counts once a duplicate record set the target made of the run's records, and leaves in the org a set it says kept.
- **Environments**: a masking stays kept beside what later resources create, and what depends on a masking run again is no longer replaced.
- **MCP**: `env_plan` takes `replace`, `replaceDrifted` and `acceptNoState`, and `env_apply` `replaceDrifted`, the flags a plan names.
- **Forge**: a clone's dry run says what it could not read of the target, and of its automation, in the same order run after run.
- **Command line, CI examples**: the package's README names `sandforge pipeline`, and the environment jobs say a full destroy keeps the state.

## [1.81.0] - 2026-11-17

Forge clones the records a query chooses, a checkpoint replays into another org, a pipeline runs with VS Code closed, and DataOps masks in slices.

### Added

- **Forge**: the SOQL tab clones each record a query chooses with what it reaches, a record they share written once, up to 2,000 records.
- **Forge**: Simulate keeps the records a query chose for the run; Results export them with their copies (CSV), and Retry writes them again.
- **Forge**: Review draws a sample's roots the oldest first, and under Which roots in a date window, under a condition or by strata.
- **Checkpoints**: Replay in another org… sets a checkpoint's records up in another org with new Ids, after a simulation; real data goes masked.
- **Checkpoints**: a refreshed sandbox's or an expired scratch org's checkpoints are kept, exported and replayed; the Home tile offers it.
- **DataOps**: Apply masks an object past one backup in slices, each backed up just before it is masked, then resumed or restored by slice.
- **DataOps**: Backup takes an object past one backup in slices, and Restore lists each set of slices on one row.
- **Automation**: Export… writes a pipeline with a cron, Task Scheduler or GitHub Actions launcher that runs it with VS Code closed.
- **Automation**: Dry run takes a pipeline along its route writing nothing; History marks the runs the command line made.
- **Environments**: a forge resource of `sandforge.yaml` takes `records` and the new draws of `fit`; a mask resource takes `slices`.
- **Command line and MCP**: `sandforge pipeline`, `checkpoint replay`, clone `--query`, `--fit-window|where|strata`, backup `--where`, `--slices`; MCP `clone_org`, `clone_records`, `checkpoint_replay`, `pipeline_plan`.

### Changed

- **Checkpoints**: 1.80 refuses a checkpoint file exported from 1.81 (format 2), and reads one taken before a replay as damaged: update teammates first.
- **Forge**: a query on the SOQL tab, in a template or in a past run clones the records it chooses with what each reaches, not whole tables: simulate it first.
- **MCP**: a call still running after 45 seconds answers with its run's handle, which `run_status` follows and `run_stop` stops.

### Fixed

- **Every module**: an export no longer fails when its Save dialog stays open past 30 seconds; it waits 15 minutes.
- **Forge**: a removal or a resume of a run that another window, a terminal or the MCP server still writes is refused, naming that run.
- **Forge**: a whole-org clone into a one-currency org keeps its opportunity lines; a task naming a record it holds back is written, that lookup empty.
- **Forge**: Verify, a removal and a whole-org dry run count the posts, account relations and person-account contacts the platform writes with a run's records, over each part of a resumed run.
- **Forge**: a removal takes the duplicate record set a run's record made with one record the target held, which it left behind.
- **Forge**: a clone of records ends a success, not partial, when the target lacks an object that nothing the run read names.
- **Seed, Frozen Dataset, Forge**: the data storage gate counts what the target's automation creates under the records, as a whole-org clone did.
- **Frozen Dataset**: thousands of contacts load and reload without `ERROR_HTTP_431` or `REPLACE_LEAVES_RECORDS`; a pilot and a load weigh only what they send.
- **Sync**: a simulation counts refused the records that carry the key of another record of the same call, as the run refuses them (`DUPLICATE_VALUE`).
- **Automation**: a pipeline never runs twice at once, a Pre-check reads again past an expired session, and a Delay says how long it really waited.
- **Automation**: the command line removes a pipeline's Seed or Sync run by the target's alias, where it refused it as another org's.
- **DataOps**: a masking past what a snapshot holds is refused before Production Guard asks anything, and names the way in slices.
- **MCP**: a seed, a clone or an apply stopped part way says the call that takes it back; removing a run still under way is refused.
- **Environments**: a whole-org clone's refusal names the keys of `sandforge.yaml` to change, not the clone's flags.

## [1.80.0] - 2026-11-17

Every refusal names a way through that exists, Sync reads past 500 records per object, and rows refused for a record lock go again.

### Added

- **Sync**: reads each object up to `sandforge.sync.maxRecordsPerObject`, 50,000 at most, where a production org stopped at 500.
- **Sync, Seed, Autopilot, Frozen Dataset**: rows the target refused for a record lock go again on their own, as Forge's do.
- **Seed, Frozen Dataset**: a clone, a CSV import or a load past the data storage the target has left is refused before it writes.
- **Autopilot**: copies a selected object up to `sandforge.forge.maxRecordsPerObject`, a million at most, no longer 50,000.
- **Checkpoints**: Records at most sets what a take holds, up to a million; the list warns before a scratch org expires.
- **DataOps**: Cleanup exports the next 1,000 records, and holds Delete back on an object the connected user may not delete.
- **Forge**: Review sets the sample drawn of each object, takes an owner by Id, and copies for the admin what a gap needs.
- **Environments**: `sandforge.yaml` clones a whole org (`depth: all`, `fit`), fits a seed, and bounds its checkpoints.
- **Command line and MCP**: sync `--max-records-per-object`, `--max-file-mb`, `--max-run-mb`; clone `--max-orphans`, `--sweep-user`; `checkpoint_take` `maxTotal`.

### Changed

- **Forge, command line**: a refused `--resume` exits 1 under its `RESUME_*` code, no longer 2 with none.
- **Forge, command line**: an `--exclude` naming no field exits 2 (`FIELD_EXCLUSION_UNMATCHED`), an `--object` no clone writes too (`TABLE_NEVER_CLONED`).
- **Command line**: `sandforge cleanup` exits 3, not 0, when it left records past `--max`; `sync --fail-on-partial` exits 3 on an object read in part.
- **Environments**: `destroy` with no state while runs of the environment are kept exits 1 (`NO_STATE`), not 0: run `state recover` first.
- **Environments**: a `sandforge.yaml` with `depth: all`, `fit`, `checkpoint.maxTotal` or `checkpoint.excludeObjects` is refused by 1.79 and earlier.
- **Checkpoints**: a checkpoint of picked objects that holds Contact also holds `AccountContactRelation`, so a run's checkpoint first takes back what the run wrote.
- **Checkpoints, command line**: `--max-total` past a million exits 2, as the page, the MCP server and `sandforge.yaml` refuse it.
- **Automation**: a pipeline's Sync step whose read stopped at its bound fails as a step with refused rows does; tick its Continue on Error to go on.

### Fixed

- **Every module**: a refusal names its cause and a way through that exists where you read it: a setting, a button, a command.
- **Every module**: finding a trigger's name in a very long refusal, or a username's shape in a long alias, no longer slows as it grows.
- **Forge**: contacts are no longer skipped when their account fails to write, and a table whose count timed out is kept.
- **Forge**: a field exclusion matches in any case, ALL counts without the objects left out, and a row lock behind a trigger goes again.
- **Forge**: a pipe or a backslash in a message no longer breaks the table of the report copied as Markdown.
- **Sync**: an object read only up to its bound says so, in the panel and on the command line, where the run said success.
- **DataOps**: a masking or a backup past what a snapshot holds says how to work in slices; `--yes` on a restore says when it means no.
- **Checkpoints**: a take past its limit names what raises it, and an org that could not be typed is no longer called production.
- **Automation**: Marketplace templates all run once installed, and a Delay or a Backup step no longer counts toward the pipeline timeout.
- **Connections**: the panel's connections honour `NO_PROXY`, as the command lines do.
- **Sync, command line**: a run whose read stopped at `--max-records-per-object` says `partial` in its JSON and run file; a dry run under `--fail-on-partial` exits 3 too.
- **Autopilot, command line**: the Forge sample a table read in part points to names the orgs and runs as printed.
- **Command line, CI examples**: an org sf does not know is signed in with `sf org login sfdx-url`; the messages and example pipelines named `sfdxurl`, which sf lacks.
- **Checkpoints**: a take past its limit names the `--max-total` that holds it and `--exclude-object`; a rewind's undo line runs as printed.
- **Command line**: `checkpoint list --org` and `env state --org` say none is kept of that org and how many of others are.
- **Sync**: a run from the panel whose read stopped at its bound ends partial in its results, history and run file, and says how to copy the rest.
- **Frozen Dataset**: a load's dry run and preview say the storage it would take and are refused past what the target has left, as the load is.
- **Frozen Dataset**: a removal without `--sweep` says what the target's automation left for the load and the sweep that takes it.
- **Forge**: a whole-org sample past the target's storage names the storage, never `--fit-within`; its refusal says what held it.
- **DataOps, command line**: `--max-records` below 100 or past a million is refused, where it was read as the bound without a word.

## [1.79.0] - 2026-11-14

Forge copies a sample of a whole org that fits the target, and the command-line scripts and MCP server come as the `sandforge` npm package.

### Added

- **Forge**: ALL can copy a sample of the org that fits the target, offered when the whole org does not, drawn spread or newest first.
- **Forge**: a sample is simulated and said per object, kept as a plan the run writes as simulated, and resumed, verified or removed like any run.
- **Command line and MCP**: the `sandforge` npm package, no checkout, Node.js 20.19+: `npx sandforge clone …`, `npx -y sandforge mcp`; `--fit share`.

### Fixed

- **Forge**: a removal takes, and Verify counts, a record the run created that a later row was linked to; only what the target held stays.
- **Forge**: the gate of ALL counts what the target's automation creates under the records, and offers a sample past the storage left.
- **Forge**: ALL reads a line item, a case comment or an order line as the detail of its master, as Salesforce lists it.
- **Forge**: Verify of a whole-org clone counts the synced quote it leaves empty, and a person account's contact, as the run said.
- **Forge**: a run says the rows it linked to its own records apart from those linked to what the target held.
- **Forge**: removing a run takes the duplicate record set Salesforce fills a second after it ends.
- **Command line and MCP**: every command printed runs as written, and an unknown alias, a missing `sf`, a username and `NO_PROXY` are handled.
- **Seed and Autopilot**: a fit says Salesforce can take several minutes to count a load in the storage left.

## [1.78.1] - 2026-11-13

A whole-org clone cut once its Bulk API job closed resumes without writing a record twice, and its removal takes what the job wrote.

### Fixed

- **Forge**: a whole-org clone killed once its Bulk API job closed resumes, each record the job wrote linked to its row, none written twice.
- **Forge**: removing such a run takes what its job wrote after the kill, and the feed items Salesforce made under its last batch.
- **Forge**: a resume held back by a Bulk API job still open names the job, its state and when to try again, in the panel too.

## [1.78.0] - 2026-11-13

Forge clones a whole org, DataOps Cleanup empties objects or a whole org, and runs get past inactive owners and Salesforce limits.

### Added

- **Forge**: the ALL depth clones the whole org, by Bulk API jobs for large objects; Simulate says what it would write and be refused for.
- **Forge**: Review names what a whole-org clone leaves out and the personal fields copied as is, and offers to empty the target first.
- **DataOps**: Cleanup empties the objects you pick or the whole org: a dry run first, then the recycle bin with Undo, or a delete for good.
- **Seed, Sync, Forge**: the API requests a run really sent are given beside what its gate priced, and Review says what discovery cost.
- **Command line and MCP**: `--depth all`, `sandforge-empty`, `apiRequests.sent`; tools `empty_preview`, `empty_run`, `empty_undo`.

### Changed

- **Forge, command line**: an `--owner-map` to a user inactive or missing in the target is refused first (`OWNER_MAP_INACTIVE`, `OWNER_MAP_UNKNOWN`).
- **Sync, Seed, command line**: a run file names its target by org Id under `targetOrgId`; read `targetAlias` for the alias.
- **Automation**: a Rewind step of an org with no alias is confirmed with its name or Organization Id, no longer with its username.
- **Frozen Dataset**: a load or reload past the API requests the target has left today is refused before it writes; its preview says so.
- **DataOps, command line**: an org the network did not reach as its automation was read refuses under `ORG_TEMPORARILY_UNREACHABLE`.

### Fixed

- **Forge**: a record whose owner is inactive in the target goes in under your user; a parent written in part no longer skips its children.
- **Forge, Checkpoints**: a call a trigger refuses for a Salesforce limit, or a record the org could not lock, is sent again, not failed.
- **Forge**: results, CSV and copied report list what the run failed with the target's codes, and a resumed run keeps copying files.
- **Removals**: a removal names what went along with the run's records, keeps what someone added under them, takes duplicate record sets.
- **Frozen Dataset**: a reload refuses before its purge would take a record someone added under one that came with a load.
- **Forge, Sync, Frozen Dataset**: the contact role Salesforce writes with an opportunity is found when its save spans two seconds.
- **Checkpoints**: a refused rewind or undo names every refusal at once, and a rewind deletes an entitlement before its account.
- **Seed, Sync, Forge**: the API requests a run is priced at count its reads, its Bulk API jobs, its resends and an automation mute.
- **Every page**: an org with no alias is named by its name or Id, never by your username, in confirmations and the audit trail too.
- **Every page**: with reduced motion asked by the system, no transition runs, not even for one frame.
- **Forge**: Review no longer jumps as it opens, and why a run stopped before writing shows in view, in your language.
- **Command line, every page**: a scratch org past its expiration date is said to be gone, with how to replace it, not an HTML page.

## [1.77.0] - 2026-11-09

A Frozen reload no longer deletes what someone made under a load, runs link only the platform's contact role, and gates count what a run writes.

### Added

- **Command line and MCP**: a refused rewind or undo names every refusal at once, under `wouldBeRefused`.
- **Command line**: `refusalCodes` in a refused `sandforge-env plan`, `rolesLinked` in a Sync gate, `heldByAutomationAfterRun` in a removal.
- **Forge, Sync, Seed, Frozen Dataset**: a removal that includes what changed names what it took along that the run never wrote.
- **Frozen Dataset**: a load, its dry run and the Load tab name the records whose identity key was left empty, not looked up.
- **Command line**: a sweep of one part of a resumed clone gives what it leaves to the other parts under `listing.otherParts`.

### Changed

- **Frozen Dataset, command line**: `load --reload` exits 1 while records added under a load would go with it: run `remove --include-changed` first.
- **Sync, Forge, Frozen Dataset, command line**: a gate's or dry run's JSON total leaves out the contact roles and records the run links, given apart.

### Fixed

- **Frozen Dataset**: a reload no longer deletes a contact made by hand under a load, or a quote it found again, and calls it a success.
- **Frozen Dataset**: a dry run counts linked what the load links, and removing an undated load keeps a record made by hand seconds after.
- **Frozen Dataset**: a reload finds a record by an identity key the rules cleared, under the value its declared default gives it.
- **Forge**: a resume links only the platform's contact role; removing or sweeping one part names what holds it and leaves the other part's.
- **Forge**: gates count what a run writes, a dry run one fewer for a row linked by unique value, and `--verify` nothing made after the run.
- **Sync**: the gate counts what the run writes, and the contact role it links is the platform's, never one made by hand.
- **Seed**: the contact role a run links is the one the platform wrote, never one made by hand under the opportunity.
- **Checkpoints**: the rewind preview counts only the emails its rewind sends, outside box unticked or on a Rewind step of some objects.
- **Environments**: a plan relays no clone flag the file does not take, and a refused destroy says the destroy is refused.
- **Command line**: runs across a clock the machine set back leave summaries and answers that `--remove` and `sandforge-env` read.

## [1.76.1] - 2026-11-09

A checkpoint preview names the refusals its rewind would meet, and removing a resumed Forge clone by its journal keeps what someone made seconds after a part.

### Fixed

- **Forge**: `--remove <journal>` of a resumed clone ends each part at its last write as the org dated it, and keeps and names a record made by hand seconds after.
- **Checkpoints, command line and MCP**: a preview names every refusal its rewind would meet, records to make again included, with what lifts each.
- **Command line**: a `--sweep-list` that says the sweep would be refused exits 3, as a refused `--sweep` does, in Forge, Sync, Seed and Frozen Dataset.

## [1.76.0] - 2026-11-08

A Frozen load asks before the target's automation fires, the panel removes a resumed Forge clone whole, and dry runs count what a run links.

### Added

- **Command line and MCP**: `checkpoint_rewind` and `checkpoint_undo` take `muteAutomation`; a refused `sandforge-env destroy` gives `refusalCodes`.

### Changed

- **Frozen Dataset, command line**: a load refuses while the target runs automation as it inserts: add `--accept-automation`, or tick the Load tab's box.
- **Sync, command line**: in `--json`, `alreadyCopied` no longer counts records linked to ones the target held, now `alreadyLinked`, and a dry run with nothing to write says `verdict` `nothing`.

### Fixed

- **Forge**: the panel removes a cut and resumed clone whole, part by part, and `--remove <journal>` keeps what someone changed between its parts.
- **Forge**: a dry run counts what the target already holds as linked and the contact roles the platform may write, and names no sender of nothing written.
- **Sync**: a duplicate or a contact role linked counts as linked, and a dry run says what the run writes without a lookup the target lacks.
- **Frozen Dataset**: Preview names what runs, its lookup filters and the contact role it links; a found synced quote waits for its products.
- **Frozen Dataset**: a default asked for says the value it takes, and a load stopped under the mute says what the mute did.
- **Checkpoints**: a rewind or an undo counts each flow once and, stopped before writing, says so and keeps the Undo before it; estimates count a second pass.
- **DataOps**: a restore and an erasure say what duplicate rules wrote, a masking waits only when one may have, and cascades run no delete automation.
- **Seed**: contact roles the platform wrote read as linked on the results and the Quick Seed and Scenario cards, with their own Export CSV column.
- **Environments**: no flag or mute is offered that the environment cannot take, a clone past its ceiling says to plan again, and a plan names linked roles.
- **Command line**: a `--verify` refused for another org says `OTHER_ORG`, `rewind` names `--accept-automation`, and no removal offers a sweep it refuses.

## [1.75.0] - 2026-11-06

Forge tells setup no user can create from a missing permission, every module keeps one contact role, and a sweep keeps what anyone changed.

### Added

- **DataOps**: a masking names the duplicate rules it will fire before you confirm, and says what they wrote during the run.
- **Checkpoints**: a rewind stopped part way names the orders it left as drafts, and what rewinding again does to them.
- **Command line and MCP**: `run_remove` takes `includeChanged`, `muteAutomation`, `leaveUndeletable`, `store`; `seed_run`, `clone_record` take `muteAutomation`.

### Changed

- **Removals, command line**: a sweep keeps what anyone changed after the run's last write and may end `partial`, exit 3: add `--include-changed` to take it.
- **Forge, command line**: `sandforge-clone` refuses a root no user can create, such as Report, with `ROOT_NEVER_CREATED`, exit 1, before reading any row.
- **Checkpoints, command line**: a rewind leaves, and names, a record out of the recycle bin whose making again fires unasked automation: exit 1, rewind again.
- **Frozen Dataset, command line**: a load its verification fails ends `partial`, exit 3, not success and 0, in the command line, JSON and page: expect 3.

### Fixed

- **Forge**: setup no user can create is left out with its reason, not BLOCKING, and Review no longer shows decided a gap the run won't apply.
- **Seed, Sync, Frozen Dataset**: an opportunity written with its contact keeps one contact role, as resumed and rehearsed Forge clones now do.
- **Frozen Dataset**: two record types sharing a label load apart, and a load no longer syncs a quote whose lines it left out, deleting its products.
- **Removals**: a clone cut and resumed is removed whole, each part saying what the next takes; a sweep's confirmation counts only what it takes and warns of your work.
- **DataOps**: the page refuses in its confirmation's words, an erasure gives each refusal its code, and no production is offered the mute.
- **Mute automation**: a lease whose journal could not be written no longer leaves another run's permission sets assigned after it.
- **Checkpoints**: a preview counts only what the rewind writes; a rewind that wrote nothing keeps the Undo before it; an Undo asks before setting an order to Draft.
- **Command line**: the last bare refusals give a code, a refused Seed or Sync run names every reason, on stderr too with `--json`, and relays name only what they take.
- **Autopilot**: the minimap draws a skipped object hollow and dashed, told apart from one still waiting by more than colour.
- **Automation**: a Rewind step asks for the org's alias, or its username for an org that has none, as its confirmation does.

## [1.74.0] - 2026-11-04

Nothing fires in an org without a question, DataOps and Frozen loads included, and every count and refusal says what a run truly does.

### Added

- **DataOps**: masking, restore, cleanup and erasure list what the org runs as they write, count its emails and offer to mute it before you confirm.
- **Frozen Dataset**: a load counts the emails the target's flows send and asks first; a reload can take back what automation made for the loads it replaces.
- **Command line and MCP**: `frozen load --reload --sweep`, `--include-changed`, `--accept-emails`; DataOps `--accept-automation`; `--sweep-list --sweep-late`.

### Changed

- **DataOps, command line**: masking, `--restore` and `sandforge-cleanup` stop where the org runs automation: add `--accept-automation`, or `--accept-emails`.
- **Automation**: an Anonymize step is refused, nothing masked, when what it fires is not accepted: turn on its acceptAutomation, acceptEmails or muteAutomation.
- **Environments**: a mask resource whose org runs automation as it masks needs `accept: { automation: true }`, and its emails `--accept-emails`.
- **Frozen Dataset, command line**: `load` is refused, exit 1, where the org delivers the emails its flows send: add `--accept-emails` or `--mute-automation`.
- **Frozen Dataset, command line**: a load or removal refused before it writes ends on `refused (CODE): …`, not `! frozen:…:error`: read `refused` in `--json`.
- **Frozen Dataset, command line**: `load --reload --sweep` reads `partial` when its sweep left records; `--include-changed` goes only with it and `remove`.
- **Migration**: an SFDMU import writes only the fields its query selects, as SFDMU does: select `all` in that query to write every field again.
- **Removals, command line**: a refused `--sweep-untied` exits 3 and reads `partial` in Frozen, clone, Sync and Seed: leave it off where other runs write.
- **Autopilot, command line**: a run refused before writing gives a code per reason, the first under `refused`, the rest under `alsoRefused`.
- **Forge, command line**: `writePlan.totalRows` and `--max-total` leave out what the platform writes itself: read `writePlan.leftOut.byThePlatform`.

### Fixed

- **Forge**: Team Selling opportunities keep their team and splits, an opportunity keeps one contact role, and setup objects no longer hold Execute.
- **Forge, Review**: it fits 1280 by 800 in six languages, and a decision on the org's own record type no longer acts on a package's of that name.
- **Mute automation**: a rule the mute lifts is said lifted, and a run takes back every set it assigned, even when its lease journal fails.
- **Sync**: the write check counts what a left-out object holds back and the prices the run writes, naming each lookup that holds rows back.
- **Frozen Dataset**: a reload's sweep takes what the loads it replaces left, keeps what was changed since, and leaves another sas's records alone.
- **Removals**: a removal reads and mutes what fires on the platform's copies, keeps late records for the next sweep, and its list counts what it takes.
- **Checkpoints**: a rewind remakes an activated order as a draft then activates it, counts the emails of orders set to Draft, and says every refusal.
- **Seed, Autopilot**: a refused `--fit` gives two sizes that differ, and Seed's offer to mute follows what its run writes.
- **Command line**: every refusal, foreseen by a dry run or met by a run or a removal, names its code on its line and in `--json`.
- **Help**: Show What's New on a patch release shows its release instead of opening nothing.

## [1.73.1] - 2026-11-03

Import from Salesforce CLI finds the orgs where the CLI printed its list out of the extension's reach.

### Fixed

- **Organizations**: an empty org list is read again from a file, the error names the `sf` that answered, and the CLI check waits 30 s.

## [1.73.0] - 2026-11-03

A `success` hides nothing any more, and nothing fires in an org without a question first; Changed lists what scripts must change.

### Added

- **Forge, Sync, Autopilot, Frozen Dataset, Compare**: a ribbon names the source and target orgs, and marks a production org.
- **Monitor**: Live Operations, Home and the side panel list a run that left part of its work undone as **Partial**.
- **Autopilot**: a run's result and audit trail name the lookups it left empty and the records it left as drafts.
- **Frozen Dataset**: removal and reload show what the target's automation runs, with a box to mute it, and can take back what it created.
- **Migration**: imports say what Sync does unlike SFDMU, read `FieldMapping.csv` and `ValueMapping.csv` and neutralize emails and phones.
- **Automation**: a Rewind step can mute the org's automation, and a step stopped by Cancel reads **Stopped**, not Failed.
- **Command line and MCP**: `sandforge-clone --fail-on-partial`, `sandforge-frozen remove --mute-automation` and `load --reload --accept-automation`.

### Changed

- **Forge, Seed, Autopilot, command line**: a refusal prints `refused (CODE): …`, `--json` gives `refused: { code, message }` on stdout; read `.refused.code`.
- **Removals**: a sweep that falls short ends `partial` or `cancelled`, not `success`; `sandforge-frozen remove --sweep` exits 3, not 0, even on a removed load.
- **Forge, command line**: `adminChanges` lists a package's missing record type as `install_package`, not `create_record_type`.
- **Sync, command line**: an upsert on `id`, `ID` or a field that is no key is refused before any write (exit 2 for `id`); name an External ID, or insert.
- **Autopilot, command line**: empty lookups or drafts end a run `partial` (exit 3 with `--fail-on-partial`); a refusal beside linked records exits 0, not 1.
- **Frozen Dataset, Environments**: removing, reloading, destroying or replacing a frozen load is refused while automation fires; add `--accept-automation`.
- **Frozen Dataset, prices**: a load whose rules clear every line item's prices exits 1 (`LOAD_CONFIG`); set a `UnitPrice` default in `requiredFieldDefaults`.
- **Checkpoints, command line**: a compared field deleted or hidden since makes `preview --fail-on-change` and `sandforge-env plan --fail-on-drift` exit 3.
- **Checkpoints, command line**: with `--mute-automation`, `rewind --dry-run` leaves muted flows out of `emails`; read `automation` for all the org runs.
- **DataOps, command line**: `anonymize` and `--dry-run` exit 1, not 0, on a hidden field or a run that would be refused; `fieldsNotFound` moves to the error.

### Fixed

- **DataOps**: a masking no longer leaves values in clear for a hidden field, an object name in another case, or rules that mask nothing.
- **Migration**: a real SFDMU `export.json` imports with its filters, and no delete runs unseen or where SFDMU would not delete.
- **Sync**: Run now no longer deletes unseen, and a run no longer orphans records, trips on a key's case or forgets records past 50,000.
- **Forge, Sync, Seed**: a refusal no longer prints a command leaving a bypass assigned, and a short sweep no longer reads as done.
- **Autopilot**: a pause no longer lets lookups and statuses out, and an object that fails part way keeps its count and the checkpoint.
- **Frozen Dataset**: lines that keep both prices load, and `--sweep-untied` no longer takes what another run of this machine just wrote.
- **Checkpoints**: a rewind no longer fires a flow its preview did not name, and a partial rewind no longer reads as successful.
- **Seed**: Knowledge articles in an org without Knowledge no longer crowd out the other objects or end the run partial.

## [1.72.0] - 2026-11-02

A run can take a checkpoint first and be rewound to it in one click, asks before the target sends emails, and takes back what automation made.

### Added

- **Checkpoint first** (Forge, Sync, Seed, Autopilot, Frozen Dataset): an option takes a checkpoint before the run's first write.
- **Rewind to before this run…** (Checkpoints): on a run's results and history, opens the rewind preview to the checkpoint it took.
- **Emails** (Forge, Sync, Seed, Autopilot, Checkpoints): a run, rewind or Undo reads whether the target delivers email and asks first.
- **Sweep** (Forge, Sync, Seed, Frozen Dataset): a removal offers to take back what the target's automation created under its records.
- **Record types** (Forge, Sync, Autopilot, Frozen Dataset): a dry run predicts, and a run reads back, the record type the target gave.
- **Fit to storage…** (Autopilot): trims a plan to the target's storage and API requests left, records kept with their parents.
- **Seed these counts** (Seed): a seed refused for storage or API requests offers the largest counts that fit and runs them.
- **Seed scenarios** take Mute automation and Checkpoint first.
- **Automation**: rename, create, open and delete saved pipelines from their row.
- **Command line and MCP**: `--checkpoint-first`, `--checkpoint-keep-days`, `--checkpoint-exclude-object`, `--accept-emails`, `--sweep-late`, `--sweep-untied`, `--fit`, `--fit-cap`, `--fit-within`; MCP `checkpointFirst`, `acceptEmails`, `fit`, `fitWithinMB`.

### Changed

- **`--accept-automation`** no longer covers emails: add `--accept-emails` where the target delivers all email or would not say, or it exits 1.
- **`--sweep`** (clone, sync, seed, frozen, `sandforge-env destroy`) takes only what is tied to the run; add `--sweep-late` or `--sweep-untied` for the rest.
- **Forge**: a run past the target's daily API requests is refused before it writes, the command line exiting 1.
- **Automation**: a scheduled Sync into a target on All email, or silent on it, is refused; a pipeline's Sync or Seed step there needs an approved Approval.
- **Automation, Rewind step**: one confirmed before 1.72.0 must be confirmed again, as its confirmation now covers emails.

### Fixed

- **Forge**: cloning an opportunity with a synced quote no longer doubles the quote's lines, nor does its removal leave the quote behind.
- **Person accounts** (Forge, Sync, Autopilot): one sent without its record type goes in as a person account, not a business account.
- **Sync**: `--dry-run --mute-automation` counts the emails of what still runs, as a real run does.
- **Removals**: records changed only by the removal itself no longer hold the run's records back.
- **Sweep**: what a sweep deletes now counts in the removal's automation check and in its mute.
- **Checkpoints**: a rewind now deletes an account holding an activated order.
- **Organizations**: a password sign-in Salesforce ignores now ends after 60 s, naming the host and proxy.

### Removed

- **Settings**: Reset to Defaults, which only switched the interface to English, with Grappe's own header and Reports' repeated module names.

## [1.71.0] - 2026-11-01

A run can mute the target's automation, a pipeline resets an org on a schedule, and every module opens on a How to.

### Added

- **Mute automation** (Forge, Sync, Seed, Autopilot, Frozen Dataset, Checkpoints): the org's bypass permission sets silence its automation.
- **Automation**: pipeline steps Seed, Anonymize, Checkpoint and Rewind, so a schedule can reset an org every night.
- **Checkpoints**: rewind some objects only, ticked in the preview, and Export… or Import… an encrypted checkpoint for a teammate.
- **How to** (every module): the steps to the module's result atop its page, in six languages, and in Help and the docs.
- **Frozen Dataset**: the Extraction card shows the rules file, and Create rules file writes one when it is missing.
- **Organizations**: log in through a custom domain (My Domain) to an org that blocks login.salesforce.com.
- **Recent operations** (Home): a row opens the module that ran it, where a failed run says why.
- **Command line and MCP**: `--mute-automation`, `--object`, `--max-records`, `--refuse-when-active`; MCP `objects` on `checkpoint_preview` and `checkpoint_rewind`.

### Changed

- **Sync**: a transform rule naming no field is refused, `sandforge-sync --config-file` exiting 1 (2 for a bad regex); give each rule its field.
- **Migration**: no longer runs its own sync, which could write every record twice; Open in Sync opens it on Sync's Execute step, to run there.
- **Seed again…** opens the template's confirmation instead of writing another full copy at once.
- **Frozen Dataset, Load tab**: pick the target yourself, never preset to the source; a purge that deletes or deactivates records needs its name typed.

### Fixed

- **Sync**: a mapping or transform changes only its own field and keeps empty fields empty, and Format date no longer writes the day before.
- **Record types** (Sync, Autopilot): a record on the master record type is no longer refused by a target that has record types.
- **Sync removals, rewinds and undos**: a record whose old lookup points to the recycle bin gets its other fields back, not counted gone.
- **Forge**: a whole-table lookup to an object the run does not write no longer makes the target refuse those records.
- **Autopilot**: a record whose parent was not written is held back, not given an empty lookup; an unusable record type stops only its own.
- **Checkpoints**: the rewind preview's boxes say plainly what each allows; in German they said the opposite.
- **Automation**: a step timeout is typed in minutes; the example 300 stopped a step after 0.3 s.
- **Compare**: the risk card no longer says "Safe to deploy" beside a high-risk change.
- **DataOps**: Restore, Anonymize, erasure and Cleanup ask first, naming what they change, and a cut-short backup is marked Partial.
- **Frozen Dataset**: an unsaved edit no longer shows Saved while runs read the saved configuration.

### Removed

- **Migration, Sync, Compare, Automation**: Migration's CSV or JSON card (use Seed's CSV Upload), Map Value, Schema Advice and the Manual trigger.

### Security

- **zod 4.6.7**: closes GHSA-mrhx-c7xc-m3w5, where an oversized collection could exhaust memory while validated.

## [1.70.0] - 2026-10-29

Checkpoints hold files and custom settings, work object by object without View All Data, and travel encrypted. Seed writes Agentforce test data.

### Added

- **Checkpoints hold files and custom settings**: linked files and attachments, and hierarchy or list settings, come back on a rewind.
- **Checkpoints without View All Data and Modify All Data**: take, rewind and undo the objects you hold View All and Modify All on.
- **Checkpoint export and import**: hand a teammate an encrypted checkpoint file, bound to its org, from the command line.
- **Rewind**: records deleted along with their parent since the checkpoint come back.
- **Histories** (Seed, Sync, Forge): a run a rewind took back is marked, and one an Undo brought back can be removed again.
- **Side bar**: Checkpoints shows when the selected org's last checkpoint was taken.
- **Agentforce test data** (Seed gallery): accounts, contacts, cases and published Knowledge articles for an agent, with a local test file.
- **Seed templates**: give an object rows of its own, each child placed under the parent row its key names.
- **Editor**: hovering a `sandforge.yaml` key says what it holds, its default and what it refuses.
- **Command line and MCP**: `sandforge-checkpoint export` and `import`, `--custom-setting`, `--accept-unseen`, `--key-env`, `sandforge-seed --scenario`, `sandforge-env state recover`; MCP `acceptUnseen`.

### Changed

- **Record types between orgs**: a bare name now means the org's own record type; write a package's as `ns__Name` in decisions, templates and `--config`.

### Fixed

- **Forge**: a flow whose emails cannot be counted, a package's among them, is now named and asked about before the clone writes.
- **Rewind preview**: a field hidden by field-level security is named hidden, no longer called deleted, and is never read or written.
- **Rewind and Undo**: uncounted flow emails must be accepted, and an Undo after a partial rewind plans only what the rewind brought back.
- **Frozen Dataset**: an old dataset whose record type name the target holds twice is refused before any write, naming both.
- **Seed**: a run that wrote Knowledge articles can now be removed.

## [1.69.1] - 2026-10-27

Every built-in Seed template now ends a success on a newly signed-up Developer Edition.

### Fixed

- **Seed**: Service Cloud Starter succeeds on an org without Knowledge, skipping its articles; a template can mark objects `optional`.

## [1.69.0] - 2026-10-26

Environments as code adds masking, saved plans, record ids for tests, MCP tools and checks as you type; Frozen's Reload keeps changed records.

### Added

- **Mask resources**: a `sandforge.yaml` can mask the records an org already holds with DataOps rules or a template; destroy never unmasks.
- **Saved plans**: save an environment's plan and apply exactly that plan later, or nothing if the org or the file moved since.
- **Record ids for tests**: a test suite can read the ids of the records each resource of an environment created.
- **Editor**: with Red Hat's YAML extension, a `sandforge.yaml` is checked as you type and its keys are offered.
- **Command line and MCP**: `sandforge-env plan --out`, `apply --plan`, `output [--json]`, `plan --accept-automation`, `plan --accept-no-state`; MCP tools `env_plan`, `env_apply`, `env_destroy`.

### Fixed

- **Frozen Dataset**: Reload no longer deletes records changed since the load; it is refused and offers to take the load back first.
- **sandforge-env**: apply and destroy say why a step was refused, and a refused removal ends exit 1, or 3 once written, instead of 0.
- **DataOps command line**: a masking's snapshot is now listed by `sandforge-backup --list` and cleared by the retention.

## [1.68.0] - 2026-10-25

Test data as code: a `sandforge.yaml` describes an environment's records, and `sandforge-env` plans, applies and takes it back on a test org.

### Added

- **Environments as code**: describe an environment's records in a `sandforge.yaml` and apply or take it back, from CI or a terminal.
- **Plan**: says per resource what an apply would create, keep, replace or delete, and refuses up front what the org's limits would refuse.
- **Apply and destroy**: an apply run twice writes nothing, a stopped one resumes, and destroy takes everything back into the recycle bin.
- **Resources**: Seed records or templates, Forge clones and Frozen Dataset loads; a seed can draw its parents from another's records.
- **Checkpoints**: an environment can be rewound to before its apply, or reset to just after it between two test suites.
- **Guards**: production is always refused, and a sandbox unless the file lists its Organization Id.
- **Docs**: [Environments as code](docs/environments.md), with a commented GitHub Actions job.
- **Command line and MCP**: `sandforge-env` (`validate`, `plan`, `apply`, `destroy`, `state`, `reset`, `--fail-on-change`, `--fail-on-drift`, `--accept-no-state`, `destroy --rewind`); `sandforge-seed --template-file`, `--run-id`, `--parent-ids`; `--remove … --preview` on Seed and the clone; `sandforge-frozen remove --preview`, `load --max-total`.

### Changed

- **sandforge-frozen**: `load --reload` is refused before any write when it would leave records changed since; run `remove --include-changed` first.

### Fixed

- **Command line**: a `--json` answer over 64 KB read through a pipe is no longer cut on Linux and macOS.
- **MCP server on Windows**: a cancelled call stops its script as Ctrl-C does, saying what it wrote and keeping its journal.
- **Autopilot**: the command line stops at the day's API requests left instead of failing part way through.
- **Seed**: an automation whose definition was refused is named with the uncounted emails, no longer counted as sending none.

### Security

- **Results page and wide reads**: a refusal with a long run of spaces no longer stalls the page, and keys such as `__proto__` are left out of rows.

## [1.67.0] - 2026-10-25

An MCP server gives AI agents Seed, the record clone, run removal and Checkpoints, and a sandbox holding real data can be marked Staging.

### Added

- **AI agents**: an agent can seed, clone, remove runs and use Checkpoints, each write confirmed by the org's alias. [Guide](docs/mcp.md)
- **Staging orgs**: mark a sandbox holding real data as Staging; Production Guard then asks before every delete, deployment or large write.
- **Command line and MCP**: MCP server `sandforge-mcp` (`seed_templates`, `seed_run`, `clone_record`, `run_remove`, six `checkpoint_*` tools); `sandforge-frozen load --write-encrypted`.

### Fixed

- **Seed and Autopilot**: a run as a Standard User is held to the day's API requests left, instead of going on unchecked.
- **Sync and Autopilot**: ask before writing when the target's automation could not be read, instead of counting its emails as none.
- **Checkpoints**: a finished rewind deletes the earlier rewinds' journals, which held overwritten values unencrypted.
- **Frozen Dataset**: loading an older dataset no longer writes masks such as `****1234` as values; encrypted fields are skipped.

## [1.66.0] - 2026-10-24

Checkpoints: keep an org's data as it is now, see what changed, put it back and undo the rewind; plus fixes from real runs across modules.

### Added

- **Checkpoints**: a new module keeps the records of a sandbox, scratch org or Developer Edition locally for 30 days; never production.
- **Rewind**: put an org back as its checkpoint holds it, after a preview; records the recycle bin lost can be made again with new Ids.
- **Undo this rewind**: for 15 days, takes back what a rewind deleted, wrote over and brought back.
- **Take a checkpoint now**: on the result of a Seed run, a Forge clone or a Frozen load.
- **Forge Gaps tab**: _For the target's admin_ lists the metadata changes the target needs, with their Setup steps.
- **Forge confirmation**: shows the last simulation's count beside each object, and asks whenever a run would write far more.
- **Seed Configure**: a Set by me filter lists the fields whose rule or value you changed.
- **Frozen extraction**: lists the fields kept unmasked with no rule; **Clear these** adds a `clear` rule for each.
- **Real-Time, Earlier sessions**: a stopped session that wrote can be taken back, as a Sync run is.
- **Command line and MCP**: `sandforge-checkpoint` (`--estimate`, `--dry-run`, `--fail-on-change`, `--yes`, `--accept-recreate`); `sandforge-clone --object … --upsert`; `sandforge-backup --list` without `--org`.

### Changed

- **Removals, command line**: `sandforge-sync --remove` and `sandforge-seed --remove` write nothing without `--accept-automation`; add it to scripts.
- **Production writes**: Seed, Sync, Autopilot and DataOps always ask first; `sandforge.safety.requireProdConfirmation` no longer turns it off.
- **Browser sign-in**: registers only the org signed in to; use Import from Salesforce CLI to add the others.

### Fixed

- **Encrypted fields**: masks are no longer copied by Sync, Forge, Clone from Org or Real-Time, nor restored over real values by DataOps.
- **Duplicate rules**: Sync, Frozen, Clone from Org and CSV Upload retry rows a Bulk job refused, so an alerting rule lets them be saved.
- **Sync**: asks before writing when the target hides its email limit or automation, and a removal keeps a record edited between two runs.
- **Forge**: asks before writing when an email limit is hidden, and clones an opportunity's product schedules whatever the cap.
- **Autopilot**: asks before writing when the target's automation is unreadable, and copies a table past 50,000 records to its first 50,000.
- **Seed**: the command line skips an `--object` its user may not create and writes the others, instead of refusing the whole run.
- **Wide objects**: a record saved during a DataOps backup or a Forge read is read again, never kept with the values of two saves.
- **Removals**: one stopped part way names what it never reached, object by object.
- **Organizations**: an org imported from the CLI with no edition is asked what it is, no longer taken for production.
- **Command line**: a flag with no value exits 2 before any org call, instead of taking the next flag as its value.

## [1.65.0] - 2026-10-22

Runs say what they would be refused before writing, the command line refuses production, and runs stay safe to take back across windows.

### Added

- **API requests**: Seed, Sync, Autopilot, CSV Upload and Clone from Org check the day's API requests left before writing.
- **Seed, command line**: a run killed part way can still be removed.
- **CSV Upload**: says its limits as the file is read, and maps columns through one list.
- **Seed Configure**: long field lists can be filtered, or narrowed to the required fields.
- **DataOps Restore**: restoring a Sync run's backup leaves the records changed or deleted since, unless you include them.
- **Command line and MCP**: one exit code table for every tool; `--fail-on-partial`, `--fail-on-drift`, `--include-changed` on restores; SIGTERM acts as Ctrl-C.

### Changed

- **Command line**: writes and cleanup on a production org are refused, and an unknown flag or bad value exits 2 before any org call.
- **Command line in CI**: a question with no terminal now stops the command with exit 2 instead of passing for yes; give `--yes`.

### Fixed

- **Wide objects**: Forge, Frozen, Sync, DataOps backup and Clone from Org now copy objects too wide for one query.
- **Seed**: writes a large object slice by slice, up to 1,000,000 records per object, instead of filling memory first.
- **Permissions**: a field hidden by field-level security, or an object the target user cannot write, is named before the run writes.
- **Sync**: a second window no longer stops or removes another's run, and removing a delta run brings back what it deleted.
- **Forge**: removing a resumed run part by part leaves no parent record behind.
- **Translated panels**: the launcher keeps its import and sign-in, and What's New shows.
- **Organizations**: the import from the Salesforce CLI names each org it could not reach.
- **Command line**: `sandforge-compare --validate` fails when its check-only deployment fails; `cleanup --since` uses the date given.

## [1.64.0] - 2026-10-22

Removing a Sync run now gives back what its updates wrote over, a killed command-line Sync run can be removed, and every page opens under 900 kB.

### Added

- **Sync**: removing a run gives back the values its updates and upserts wrote over.
- **Sync, command line**: a run killed, stopped with Ctrl-C or failed part way can be removed with `--remove`.

### Fixed

- **Sync**: a Bulk job that failed after the org opened it is now removed with its run.
- **Forge**: removing a resumed run part by part also removes the parent record one part wrote for the other.
- **DataOps Restore**: restoring a Sync run's backup no longer sends a record twice.
- **Real-Time**: starting a session no longer leaves unhandled errors behind.

## [1.63.0] - 2026-10-21

Every run that writes can be taken back, CSV imports and clones included, even when its window closed in the middle of a write; Sync keeps the lookups between objects that point at each other, and every page loads lighter.

### Added

- **CSV Upload, Clone from Org**: what they create is listed in Earlier seeds and can be removed, as a seed is.
- **Sync removal**: can sweep what the target's automation created from the run's records, from the panel or with `sandforge-sync --remove --sweep`.
- **Real-Time**: an option to keep contact points as read, for objects matched by Id or external id too.

### Changed

- **Sync**: sets a lookup between objects that point at each other once both are written, instead of leaving it empty.
- **Sync results**: records written without a field or a lookup show as plain lines, not refusals.
- **Stopping a run**: a plain question with Stop the run and Keep running, nothing to type.
- **Sentences that name an object**: use its label, as the org shows it.
- **Panel tabs**: named as the navigation names each module, in your language.
- **Sidebar**: long module names and the demo-data button wrap instead of being cut.
- **Pages**: each loads only the English text and the code it uses; the base every page shares is 491 kB instead of 874.
- **Translations**: Spanish says respaldo, Portuguese lista de opções, French and German Automatique; Japanese spaces Latin words as Salesforce's Japanese interface does.
- **Command palette**: the Help entry reads Help, as in the navigation.

### Fixed

- **Seed, Sync**: a Bulk job still running when the window closed is read back, and its records are removed with the run.
- **Frozen Dataset**: a load stopped part way keeps its mapping batch by batch, so its removal and its sweep find every record.
- **Forge**: an upsert cut off part way is reconciled by its external id values: the records it created are removed with the run, the ones it updated are left alone.
- **Sync delta**: an object whose lookups were left unset is read again next time, and the results say so.
- **Production Guard**: its refusal to delete in a production org is worded in your language and names the org by its alias.
- **Seed gallery**: Back from a template keeps the keyboard on the card it was picked from.
- **Keyboard and screen readers**: Sync's tabs have their panel; Monitor's loading page has its heading.
- **Command line**: `sandforge-clone` names the objects its caps cut.

## [1.62.0] - 2026-10-21

Copies between two orgs check before they write, never duplicate, keep personal data private, and every run can be seen, stopped and taken back.

### Added

- **Live Operations**: lists every run that writes, DataOps, cleanups, erasures, pipelines and Real-Time included, updated as it goes, each with a Stop.
- **DataOps backups**: can be deleted, one or all of an org's; new backups expire after `sandforge.backup.maxAgeDays` (30), older ones stay until you delete them.
- **Forge results**: open the cloned record in the org.
- **Quick Sync results**: remove what the run created, or open it in History.
- **Seed's Clone from Org, CSV Upload**: a Stop while they write.
- **Settings**: say what each AI feature sends to Anthropic; remove the key and its conversations.

### Changed

- **Sync**: writes parents first whatever the order objects were added in; a saved configuration run again leaves out what an earlier run copied.
- **Sync**: checks volume, data storage and the target's daily emails before writing, as Forge does.
- **Sync**: one question, asked only when the target may hold the record, replaces Direction and Conflict Strategy; results show what was written in plain lines, not as refusals.
- **Forge**: a clone from one record takes the whole graph unless you set Records per object, and says where a cap cut an object.
- **Forge Review**: warns before Execute leaves gaps undecided; the Anonymization tab is always reachable.
- **Clone from Org**: neutralises emails and phone numbers by default and refuses a clone past the target's daily emails.
- **Neutralised phone numbers**: keep the original's layout, so the target's format rules accept them.
- **DataOps masking**: keeps the values first, so Restore can put them back.
- **Autopilot**: waits as long as the run takes and refuses a second run on the same target.
- **Saving an AI key**: no longer turns on sending failed runs to Anthropic.
- **Keyboard and screen readers**: focus follows each page and step, runs announce how they ended, graphs and org pickers work from the keyboard.
- **Walkthrough**: the Connect step completes once an org is registered.
- **Translations**: each language names modules and Salesforce terms as Salesforce's own interface does, consistently.

### Fixed

- **Seed's Clone from Org**: writes between two orgs that do not share their users.
- **Forge removal**: from the panel, also deletes the rows of a write call the run was stopped during; can be stopped.
- **Sync**: an insert between two sandboxes of one production no longer takes the target's values.
- **Earlier seeds**: a seed still writing can no longer be removed.
- **Reports**: a stopped Seed, Clone or CSV import reads cancelled.
- **Command-line snapshots**: kept in your own folder, readable by you only.

## [1.61.0] - 2026-10-20

The first five minutes: a new user goes from no org to seeded data, errors read in plain words, and SandForge starts lighter.

### Added

- **Launcher**: with no org, imports the orgs the Salesforce CLI already has or signs in with the browser; with one org, fills it with Seed.
- **Walkthrough**: a step to fill an empty org with demo data.
- **Seed**: lists the target's automation before writing, and refuses a run whose emails would exceed what the org has left today.
- **Seed**: a choice of locale for generated names and addresses.
- **Forge command line**: copies whole tables (`--object`, `--where`) on the panel's streamed path.
- **Seed command line**: writes through Bulk API past 200 records, as the panel does.

### Changed

- **Errors**: every module explains a Salesforce error from one catalogue, in the panel's language, with a next step and a Help search for an unknown code.
- **Sync results**: refusals are grouped by code and field.
- **Home**: recommends filling a fresh Developer Edition, and opens from the launcher.
- **Currencies**: a price entry goes in the currency of the opportunity, quote or order its lines are written in; quote lines follow their quote; dated rates are detected from the org's currency settings.
- **Sync**: writes price entries on the target's standard price book, standard prices first.
- **Forge and Autopilot**: a Developer Edition's email alerts count against its daily emails, and the clone command line refuses past them.
- **Real-Time**: emails and phone numbers are neutralised by default, as in Sync.
- **Startup**: SandForge does nothing until one of its views opens; the extension bundle is a third smaller and each panel page loads on its own.
- **Help and Reports**: release their page while hidden.
- **Seed data**: company names stay distinct past the built-in catalogue.
- **Documentation**: the README and guides lead with filling an empty org, say how each run is taken back, and Autopilot has its guide.

### Fixed

- **Forge resume**: a run stopped during a write call no longer writes that call's rows twice; verify reports extra records in the run's window.
- **Forge whole-table runs**: an owner the target lacks is left out instead of every row being refused.
- **Autopilot**: a product priced in two currencies no longer collides on its standard price.
- **Connection errors**: say what happened and offer Reconnect.
- **Command lines**: Ctrl-C stops Frozen, Autopilot and DataOps cleanly, a DataOps restore included.
- **Organizations page**: an org card no longer nests buttons.
- **Sync results**: the standard price book note is no longer shown as an error.

## [1.60.0] - 2026-10-20

An empty org fills in one click: Seed opens on templates sized for a new Developer Edition, which is no longer treated as production.

### Added

- **Seed**: two light starters lead the gallery, CRM Starter (about 300 linked records) and Leads & Activities.
- **Seed**: checks the data storage a run needs before writing anything.
- **Seed results**: refusals grouped by code and field with a hint, and a link to a created record in the org.
- **Quick Seed**: a run can be cancelled.
- **Sync and Autopilot**: emails and phone numbers are neutralised by default; an option keeps them.
- **Frozen**: the salt is kept in the editor's secret storage, with commands to copy it or use a teammate's.

### Changed

- **Seed**: opens on its template gallery, with one confirmation and the org preselected.
- **Seed templates**: products are priced on the org's standard price book, and objects the org lacks are skipped by name.
- **Seed data**: names, companies, addresses and dates vary from run to run and follow the org's locale.
- **Seed**: a run is kept on disk as it writes, so an interrupted run can still be removed.
- **Seed Configure step**: lists an account's fields for the chosen record type.
- **Developer Edition**: a development org everywhere, as Trailhead playgrounds are; a production org keeps every guard.
- **Removals**: past 10 000 records of one object they use a Bulk API job, and dependents are read once per relationship: 12 000 contacts in under a minute.
- **Sync**: an owner the target refused is left out of later objects from the start.
- **DataOps restore**: writes only the rows that differ from the org; an option rewrites them all.
- **DataOps Backup tab**: lists the objects the masking plan covers.
- **Autopilot**: three wizard steps, the compliance framework under Advanced.

### Fixed

- **Seed**: a long run no longer loses its page or asks to try again while it is still writing.
- **Seed**: records watched by a duplicate rule are no longer refused.
- **Seed**: a field the org requires without a rule is filled, and named in the results.
- **DataOps Restore tab**: the Restore button no longer sits inside a selectable card.
- **Clone command line**: prints what its scan added.

## [1.59.0] - 2026-10-19

Line items keep their parent's currency, Seed picks its record type and cleans up after the target's automation, and the bulk paths hold past 10 000 rows.

### Added

- **Seed panel**: picks the record type to write, person or business, and refuses a mix.
- **Seed panel**: lists earlier seeds, each removable from any window, after a reload too.
- **Seed removal**: can sweep what the target's automation created during the run, from the panel and with `--sweep`.
- **Currencies**: dated exchange rates are used where advanced currency management is on, by the opportunity's close date.

### Changed

- **Currencies**: line items follow their parent's currency and its conversion, in Forge, Sync and Autopilot.
- **Forge**: a price entry in a currency the target lacks gives way to the source's own entry in the currency written, or is converted and said.
- **Autopilot**: follows Account by default, reading only the accounts the selected records reference.
- **Autopilot object list**: "select all" counts nothing until asked, and the objects the target lacks are listed but not selectable.
- **Autopilot**: leaves a person account's contact to the platform and links its children to it.
- **Autopilot write gate**: sizes a person account at 4 KB, as Forge does.
- **DataOps CCPA**: without an object, masks the person accounts as well when the org has them.
- **Validation rules**: their formulas are read 25 per request, so a large org is read in fewer calls.

### Fixed

- **Backup command line**: `sandforge-backup --restore` writes again into a Developer Edition or a sandbox, and exits 1 when the snapshot or the restore fails.
- **Sync delta**: a copy it deleted is no longer linked to by a later run.
- **Frozen**: an axis on a checkbox, number or date field is queried without quotes, as Salesforce requires.

## [1.58.0] - 2026-10-17

Person accounts and multi-currency tested on real orgs: amounts keep their value, and every module writes each account as its kind.

### Changed

- **Currencies**: a currency the target lacks is replaced by the record type's default or the corporate currency, and the amounts are converted at the source's rates, in Forge, Sync and Autopilot.
- **Sync simulation and Autopilot plan**: predict the currency replacement and its conversion.
- **Frozen defaults**: required picklists are kept without a rule.
- **Frozen**: a business account's Name and a person account's last name are asked where the rules leave them empty.

### Fixed

- **Autopilot**: writes each account as its kind, person or business.
- **Autopilot**: holds back a record whose parent it refused.
- **DataOps masking**: covers a person account's own fields — names, email, phones, birthdate.
- **Frozen verification**: counts apart what the preview said it could not load.

## [1.57.0] - 2026-10-17

Sync links across runs, DataOps masks from the command line, and every module reads a large org within Salesforce's limits.

### Added

- **DataOps command line**: `sandforge-dataops anonymize` masks with a filter and a dry run, takes a snapshot first and restores from it.
- **Seed panel**: a run can be removed from its results.
- **Seed command line**: writes person accounts for a person record type.
- **Frozen preview**: lists the target's active validation rules, with their fields.

### Changed

- **Sync**: a saved configuration remembers the records its runs wrote, so a later or delta run links to them.
- **Sync**: a lookup to another row of the same write is set in a second pass.
- **Sync**: a parent refused as a duplicate of one record is linked to it, and its children follow.
- **Autopilot**: the first scan lists the org's objects without describing them.
- **Autopilot**: the write gate counts the emails the target's flows would send.
- **Frozen**: a default for a name or a unique field gives each record its own value.
- **Frozen**: business hours, which the platform never deletes, are found again by name.
- **Frozen**: the extraction reuses the selection's graph while the source's schema is unchanged.
- **Validation rules**: an insert's caveat leaves out rules that only fire on a change.
- **Automation report**: reads flow metadata within Salesforce's composite limits, 1 500 start conditions at most.
- **Forge removal**: sweeps what the target's automation created before it deletes.

### Fixed

- **Backup and Frozen command lines**: a production write nobody confirmed is refused.
- **Forge**: a cancelled run shows as cancelled, not as an error.
- **Forge removal**: a parent a swept child's roll-up touched is no longer kept as changed.
- **Forge command line**: Ctrl-C stops the run as the panel does, audited and resumable.
- **Seed**: a row a validation rule refuses is written again without the field it names.
- **DataOps**: masking and restore take a Developer Edition for development.

## [1.56.0] - 2026-10-16

Frozen Dataset tested on a large org: a dossier stays a dossier, a load says what it could not write, and personal attributes stay cleared.

### Added

- **Frozen removal**: can first sweep what the target's automation created during the load (`--sweep`, `--sweep-list`).
- **Frozen extraction**: lists the required fields the rules leave empty, and the fields kept without a rule.
- **Sync simulation**: lists the target's active validation rules, which it cannot evaluate.

### Changed

- **Frozen scope**: a dossier reads children only under the records reached from its root, not every sibling of a parent it names.
- **Frozen budget**: a refusal names the heaviest objects to leave out.
- **Frozen load**: records whose required parent the configuration excludes are left out, not asked a placeholder.
- **Frozen verification**: says failed or partial when objects were refused or held back.
- **Frozen defaults**: platform settings and restricted picklists are kept without a rule, never a personal attribute.
- **Personal-data detection**: names gender, salutation, marital status, nationality, religion and other personal attributes, in English and French.
- **Autopilot**: reads a table page by page past 2 000 rows.

### Fixed

- **Frozen**: datetimes with an offset are shifted, no longer cleared.
- **Frozen**: the control no longer takes a record type's own name for a leak.
- **Frozen**: children of a refused parent are held back, never written without it.
- **Autopilot**: fictitious values fit email and phone fields, and a personal picklist is emptied.
- **Seed**: a record's phone and mobile numbers differ.

## [1.55.0] - 2026-10-16

Sync, Seed, Autopilot and Frozen tested on a large org: each writes what it says it will, within bounds.

### Added

- **Seed command line**: `--remove` takes a run back from its summary; `--seed` makes a dry run predict the run; `--locale` and `--record-type`.
- **Autopilot write gate**: a run past the target's data storage is refused, a large one asked first (`--max-total`, `--max-depth`, `--max-objects`).
- **Frozen selection**: says each step, and keeps what it decided when it times out or is stopped.
- **Sync page**: Save sits next to the reason Run waits for a configuration that copies files.

### Changed

- **Autopilot scope**: copies the selected objects and only the parent records they reference, within Forge's bounds, not whole tables.
- **Autopilot compliance**: personal fields are found without AI; AI findings add to them.
- **Sync record types**: mapped by API name; a type the target lacks or closes to the user holds the row back.
- **Sync simulation**: predicts person-account fields, record types, refused parents, required fields, lengths and unique values.
- **Forge stops**: each names the discovery or run it stops; a discovery no longer silences another panel's.
- **Forge history**: a run keeps at most 2 000 ids in memory; the rest are read from its journal.
- **Frozen selection**: asks each describe once, with far fewer API calls on a large org.

### Fixed

- **Sync**: no person-account fields on business accounts.
- **Sync**: children of a refused parent are held back, never written without it.
- **Seed**: emails and phones get fictitious values.
- **Forge**: a stopped run no longer blocks the next one in the same window.
- **Forge graph**: background visible in a light theme.
- **Automation**: a scheduled pipeline with a step no release runs records the missed start.
- **Sync delta**: says how many changed legacy attachments it left as copied.

## [1.54.0] - 2026-10-15

Forge tested on a large org: what its automation creates can be swept, and its report reads every flow.

### Added

- A Forge removal can sweep what the target's automation created during the
  run: records created by the run's user inside the run's window, listed and
  asked before any delete, refused where the user likely worked by hand
  (`--sweep`, `--sweep-list` at the command line).

### Changed

- The automation report reads up to 500 flow start conditions in grouped
  calls, with fewer API requests, and says per object what it left unread.
- Verify tells a lookup the target's filter emptied, or its automation set,
  apart from a broken one.

### Fixed

- A rehearsal leaves a person account's contact to the platform, as the run
  does, and judges its children against it.
- A backup says whether it stopped short with a boolean.

## [1.53.0] - 2026-10-14

A resumed Forge run picks up exactly where it stopped, and the canary covers Sync.

### Added

- The Sync command line runs a saved config, delta and files included, and a
  removal it runs tells the config what went.
- The canary syncs its own records in full, then in delta, then removes the run.

### Changed

- Removal and the Id map export read a Forge run's journal page by page, and
  its removal stamps stay beside the journal.
- The Forge graph line counts included, empty, not counted and left-out
  objects the same way in a dry run and a real one.
- A removal confirmation counts files as files.

### Fixed

- A resumed Forge run copies the files left to copy, and links rather than
  copies again a file the stopped part copied.
- A Forge resume no longer gives back a status twice nor resends a lookup the
  stopped part filled.
- A Forge resume is no longer refused because an empty table of the graph
  changed meanwhile.
- A Forge retry counts what the run it retries wrote through the object's
  filter.

## [1.52.1] - 2026-10-14

### Changed

- **Marketplace listing**: its name and description say what SandForge is for,
  realistic data for Salesforce sandboxes, and fit in what the listing shows,
  in six languages.
- **README**: one text for GitHub and the Marketplace, a short line per
  module with a link to its guide, an animated tour of a Forge clone, and a
  guide for the AI Assistant.

### Fixed

- **Forge and Autopilot graphs**: the minimap shows the objects, coloured as
  the legend says, and it and the zoom controls follow the VS Code theme.

### Security

- **AI replies**: a reply that opens a code fence and never closes it is read
  at once; it could hold the extension for seconds.

## [1.52.0] - 2026-10-14

What a run writes can be taken back, however large the run.

### Added

- A Sync run can be removed from its history entry or its results: the records
  and files it created, files first, records changed since kept unless
  included, refused on a production org.
- A Forge run from a record keeps a journal too, and can be resumed.
- The Forge Id map export writes from the host, piece by piece.

### Changed

- Past 50,000 records, a Forge run's ids stay in its journal rather than in the
  history and the removal plan; removal, Verify, Retry and the export read
  them from there.
- A Sync delta run looks for newly attached files only past the newest it
  already looked at.

### Fixed

- The ids an insert returns are written to the journal before the run goes on.
- A resumed run from a record fills the lookups its stopped part owed.
- Lookups a record owes on two pages are sent once, and a conflict between them
  is found.
- The Sync help no longer says delta runs do not exist.

## [1.51.0] - 2026-10-14

A Forge run that stopped can be resumed, and every stop says what it left.

### Added

- A Forge run of whole tables that stopped, crashed or lost its window can be
  resumed from its results, the history or Live Operations, or with
  `--resume` at the command line.
- A Sync delta run with files copies files newly attached to records that did
  not change, and replaces changed legacy attachments where Production Guard
  allows a delete.

### Changed

- What a Forge run keeps goes to disk, and its second pass runs page by page.
- An object with a record type closed to the user is held back whole before
  its first page.
- Every run the user stops is audited as cancelled.

### Fixed

- A Forge clone cancelled while its journal opened no longer starts.
- The run gate leaves out what the run it retries or resumes already wrote.
- A pipeline holding a step type no release has is refused with a reason and a
  history entry, and the scheduler says why it is not scheduled.
- Run and Simulate wait for a Sync config that copies files to be saved.
- A backup stopped between two objects names the objects it never reached.

## [1.50.0] - 2026-10-13

Sync runs on its own, pipelines can write after an approval, and a canary watches.

### Added

- Sync delta: a saved config reads only what changed since its last clean run,
  can carry deletions over, and runs full after a scope change or a reset.
- Sync copies the files of the records it copies, within the target's storage
  and two caps (off by default).
- The Sync page runs a saved config now.
- Automation: an Approval step, a Condition editor, and a Sync step that runs a
  saved config, after an Approval where Production Guard would ask.
- DataOps exports a backup from the host, page by page, to the file you pick.
- The Restore tab offers a backup that failed part-way, marked partial.
- A weekly canary runs SandForge's own commands against two Developer Editions.
- Forge reads and writes a run of whole tables page by page, counts before it
  reads, and takes its ceiling from `sandforge.forge.maxRecordsPerObject`.

### Changed

- Automation no longer has Script, Loop and Parallel steps; a pipeline that
  holds one is refused by name.

### Fixed

- A Cancel sent while Production Guard is asking stops a Frozen removal or a
  Sync run before it writes.
- A removal the user stops is audited as cancelled.
- A pipeline's Sync run is recorded as such and is not cut by the pipeline's
  time budget.
- Sync writes a record again without the lookup on either form of the
  cross-reference refusal.
- Files left by a backup that never saved its metadata are removed after a day.
- A Forge rehearsal links a row the target already holds, as the run does,
  instead of refusing it and every row under it.
- A run not yet removed keeps its removal plan when later runs fill the store.
- An approval given to a pipeline's Sync step answers Production Guard only
  while that run lasts.

## [1.48.0] - 2026-10-13

Backups hold whole objects, and every long wait can be stopped.

### Added

- A DataOps backup reads every page of an object, up to
  `sandforge.backup.maxRecordsPerObject` (50,000 by default), and writes each
  page to disk as it arrives.
- A Frozen removal can be stopped from its card.
- NL2SOQL, the Forge plan and the pipeline generator can be stopped.
- Migration saves its selection as a Sync config.

### Fixed

- A backup that stops at the cap or fails part-way says so per object, and a
  restore of it warns that it brings back only part.
- A masking run's resume gives no fictional name the first part gave.
- Frozen offers Verify only for a target a load went into.
- The Gaps tab and the removal confirmation read the target again on demand.
- A stopped Autopilot run counts the emails it held for their task.
- Autopilot answers with a translated message when its module is not ready,
  instead of waiting for the timeout.

## [1.47.0] - 2026-10-09

What a run leaves is said, and what Review shows can be read again.

### Added

- Review's Automation tab and its bypass assistant read the target again on
  demand: a permission set just assigned shows as held.

### Fixed

- A stopped Autopilot run counts the lookups it left empty and the statuses
  it did not give back.
- DataOps audits a count that fails, and a resume reads back the records of a
  write whose answer never came before masking them again.
- Frozen keeps the last verification per target org.
- The AI pipeline draft shows its suggestions in the user's language.
- `NOT_INITIALIZED` reads translated on the Autopilot and CSV import pages.

## [1.46.0] - 2026-10-09

Every module can now be previewed, stopped and taken back, and the clone
command does what its flags say.

### Added

- **DataOps**: a Preview of a template on five rows of each object, before
  and after; Resume an anonymization where it stopped; saved templates take
  Constant and Truncate, and a Mask keeps its last characters.
- **Frozen**: a Preview of a load (`load --dry-run`), Cancel from the Load
  tab, and loads into a Developer Edition.
- **Forge**: a rehearsal judges the updates a run makes after its inserts; a
  validation rule's bypass comes with the permission set holding it; Forge
  asks before an uncapped read past 50 000 rows of an object.
- **Autopilot** runs and **AI** chat questions can be stopped; Migration edits
  the imported config before it runs; an org opens in the browser from its
  card; an audit entry links to its run.
- **CLI**: `--audit <file>` on the clone command.

### Changed

- A Seed clone or a Forge run whose second pass leaves lookups empty ends
  partial.
- Sync offers managed-package objects again.
- Every module's Production Guard refusal reads in the user's language.

### Fixed

- `--upsert` upserts: every run inserted.
- On an org in another language than English, validation rules had no field.
- A second `--remove`, and `--verify` after one, look only at what is left.
- Two phone numbers of a run never share a fictional one.
- The sync command refuses User, histories and file objects, as the panel
  does.

## [1.45.0] - 2026-10-09

A clone says before it writes when the target would run out of emails, and
a partial backup says what it holds.

### Added

- **Email budget**: before a clone writes, the emails the target's flows
  would send for its records are counted against what the org has left
  today (single emails for a Send Email, workflow emails for an alert). Past
  that limit a record whose flow fails is refused, so the panel asks and the
  command says it.
- **`sandforge.showWhatsNew`** turns the What's New panel off.

### Changed

- A Block duplicate rule read from the target's metadata is a warning: it
  refuses only the rows it matches. A rehearsal that meets a refusal makes it
  blocking.
- A patch release no longer opens the What's New panel.

### Fixed

- A backup the tier's bound cut short says so on the DataOps page, with the
  objects it holds only part of.
- `--rehearse --json` prints what the target refused on stderr.

## [1.44.2] - 2026-10-07

### Fixed

- **Discovery no longer cuts a child holding records** while empty standard
  objects fill its cap: an empty table takes no place under it, and nothing
  is reached through one.

## [1.44.1] - 2026-10-07

### Fixed

- **A bypass the user holds reads as held**: the Automation tab and the clone
  command no longer say a custom permission is missing, nor give the command
  to assign it, when the user already holds it.
- **A dependent picklist value its controlling value refuses** is left out
  before the write on an object without record types, as it already was on
  one with record types.

## [1.44.0] - 2026-10-06

After a clone writes, it can be checked, kept removable and accounted for;
before it writes, Review exposes every control a run takes.

### Added

- **Verify** on Results and `--verify` in the CLI: what the run created is
  there, its links point at the parents it wrote, and what changed since is
  named, once the target has settled.
- **Review's Controls tab**: fields to leave out, a filter and renames per
  object, the record cap and owner mappings, with a graph search and a
  branch left out in one click; the CLI takes `--config` and `--template`.
- **What fires on update** — a lookup filled in later, an order given back
  its status — is put to you with what fires on insert, and a removal lists
  what fires as it deletes.
- **A bypass assistant** shows the command that assigns a permission set
  holding a flow's bypass; SandForge never runs it.
- **The audit trail** says how each run was set up and exports to CSV or
  JSON.
- **Rows a gap names exactly** can be skipped.

### Fixed

- **A run stays removable** past the last 20 runs, a CLI clone interrupted
  with Ctrl-C leaves a summary `--remove` can use (`--summary`), and a
  record neither found nor in the recycle bin is said not visible, never
  removed.
- **Before a run**, the user is told what may refuse taking it back.
- **A simulation** says what a real run would do with emails and phones.
- **The README and the Marketplace page** show the current product and how
  to start safely; Forge refuses a production org rather than asking twice.

## [1.43.0] - 2026-10-06

Before a clone writes, it can say what the target would refuse, row by row,
and let you decide.

### Added

- **Simulate** on Review: the run goes through its write stage and writes
  nothing, then lists what the target would refuse or change.
- **Rehearse** on Review: a sample of the rows is sent to the target inside
  transactions that are rolled back, for the platform's own verdict; the
  clone command rehearses with `--rehearse`.
- **The Gaps tab**: what the target's metadata, a simulation or a rehearsal
  found against the rows, each with a decision in one click (map a value,
  leave it empty, set a default, truncate, map a record type, leave the
  object out, ignore), kept in the run's config and template.
- **Review reads the target's metadata** first: active validation rules and
  their bypasses, duplicate rules that block, fields only the target
  requires, lookup filters and the day's API budget.
- **Results acts on the run**: a created record opens in the target, the
  results save to CSV or JSON, the run can be removed in place, and objects
  skipped whole can be retried.
- **Templates** keep the objects left out, the fields anonymized, the file
  copy and the decisions, and export to and import from a JSON file.
- **Sync** pauses and resumes from Live Operations.

### Fixed

- **Every REST writer keeps the target's assignment rules off**, Seed,
  DataOps, Autopilot and Sync included.
- **The rows of a call that may have committed** are named in the result
  and the removal.
- **An expired session and SandForge's own refusals** are translated.
- **Seed** makes up its companies and usernames; **Frozen** catches text
  fields named for an email or a phone number.
- **DataOps** names the template fields it could not find, and says how much
  of each object the latest backup holds before an Anonymize.
- **Reports** says when its list could not load; **Compliance** says its
  status in words; the depth field refuses what discovery refuses.

## [1.42.0] - 2026-10-06

A clone checks what it is about to do before it writes, and writes no email or
phone number that reaches anyone.

### Added

- **No deliverable email or phone number by default**: Forge writes addresses
  under `.invalid` and phone numbers in a fictional range; **Keep emails and
  phone numbers as they are** turns it off.
- **A run's checks before it writes**: a production target is refused (a
  Developer Edition org and a scratch org are not production); automation that
  fires on insert, and a run above `sandforge.safety.confirmAboveRecords`, are
  put to you first; a run the target's data storage cannot hold is refused. The
  clone command needs `--accept-automation`, and stops past `--max-total`.
- **The Automation tab sees more**: processes, workflow rules and their email
  alerts, after-commit and scheduled paths, assignment and duplicate rules,
  bypasses in Decisions and custom settings, and what sends messages. Forge's
  writes keep assignment rules off unless `--apply-assignment-rules`.
- **Sync can be simulated, paused and cancelled** from its page.

### Fixed

- **DataOps Anonymize masks every row** of an object, and a run that leaves
  rows says how many.
- **Seed's data reaches nobody**: reserved email domains, fictional or
  unassigned phone ranges, a company's name on an account.
- **A Forge write survives a transient failure** without writing a row twice,
  retries locked rows, and leaves out up to three refused fields.
- **Ten more errors are explained**, each with a link to the guide.
- **No dead button or "coming soon"**: Seed exports its results; Reports and
  Automation offer only what runs; Compliance follows the run's real
  anonymization.

### Removed

- **Sync's `manual` conflict strategy**, which applied the source's values; a
  draft that holds it reopens on target wins.

## [1.41.1] - 2026-10-02

SandForge has a new mark: the forge's fire rising out of a sandbox.

### Changed

- **A new mark**, the forge's fire rising out of a sandbox, on the Marketplace
  icon, the activity bar and the side panel's header, where the Forge
  module's flame stood for the whole product; the README opens with the new
  logo, and the brand set for LinkedIn and GitHub sits in `assets/brand`.

## [1.41.0] - 2026-10-02

Review says what the target runs before a clone writes, and Bulk writes keep
every field of every row.

### Added

- **Review has an Automation tab**: per object the run writes, the target's
  active record-triggered flows and Apex triggers, on insert, update and
  delete, and the custom permissions that keep a flow from starting for the
  user who holds them; the clone command prints it before it writes, under
  `targetAutomation` with `--json`.
- **`--list-objects --json`** prints the graph as JSON, and a second
  `--remove` of a run knows what the first one wrote, from a file kept beside
  the summary.

### Fixed

- **A Bulk API write sends every field of every row and finds each row's own
  answer**: fields a row held that the first row did not were lost, and the
  ids of the rows were not found again, though the records were written; a
  write past 10 000 rows went nowhere.
- **A removal, or a reload's purge, tries once more what it was refused** once
  the rest has gone, never takes for gone a record it could not read, and a
  Frozen removal no longer counts as kept what the platform deletes with a
  contact or an email the load created.
- **A record whose required parent is of an object outside the graph gets that
  parent read by id**, with nothing read under it, so a case's invoice
  junction goes in with its invoice.
- **A Frozen load writes again a row the target refuses** for a restricted
  picklist value or a validation rule, without the field or with its declared
  replacement.
- **The Forge results page lists the run's notes apart from its errors**,
  counts an object with two reports once, and explains a lookup left empty, an
  object the target lacks or takes no insert of, and a refusal from the
  target's automation.
- **The discovery screen's counters follow only the discovery the flow waits
  on**, and the CI examples take a clone back with `--remove` on Node 24.

## [1.40.2] - 2026-10-01

Forge clones more of a real case: a record type that takes none of a
picklist's values, a policy whose insured was not read, person accounts on
both sides. The clone command removes what it wrote.

### Added

- **The clone command removes what a run of it created** with
  `--remove <summary.json>`, as the wizard's removal does; it refuses a
  production target, for a clone as for a removal, and in `--json` mode only
  the JSON goes to stdout.

### Fixed

- **A row the target refuses for a restricted picklist value is written again
  without that field**, as one a validation rule refuses, and the results say
  which refused each field: a record type never given values of a field takes
  none, while the check before the write reads them all.
- **A record whose required parent was not read gets that parent read**, so an
  insurance policy whose named insured is not the case's account is cloned
  with its coverages; a lookup left empty because its record is not in the
  clone is said so, not counted as failed, and an object the target lacks is
  said once.
- **A Frozen load links each person account's contact to the one the platform
  wrote with the account**, instead of sending a second one and setting a link
  no write sets; where the target holds the account as a business account, or
  has no person accounts, the contact goes in as a contact of that account.
- **Forge sends a person account's contact as one of its own where the target
  wrote none with its account**, a target without person accounts or a
  business record type included, and the removal confirmation no longer counts
  as kept what the platform deletes with the records the run created.
- **A parent Forge copies from outside the graph gets the checks a row gets**:
  its picklist values per record type, one more try without the fields the
  target refuses, and its person account's contact linked.
- **An unrestricted picklist or a combobox keeps the value read**; a standard
  status, stage, priority or role is still checked.
- **A lookup only an insert sets is never sent in an update**, a lookup the
  user left out is never written, and a renamed lookup is owed under its
  target name.
- **A Forge discovery that answers while its page is away is kept** and shown
  when the page comes back; only the latest discovery's answer counts.

## [1.40.1] - 2026-10-01

Forge handles what a real clone met: picklist values per record type, a
validation rule on one field, and person accounts.

### Fixed

- **A restricted picklist value is checked against the record type the row
  gets in the target**, and its controlling value: a refused value is replaced
  by the record type's default or left out, and the results say which.
- **A row a validation rule refuses on a field it names is written again
  without that field**, and the results say which field and why; every
  refusal now names its fields.
- **A person account's contact is never written on its own**: the run links
  the one the platform created with the account, and a reference no write can
  set no longer orders the run.
- **The output channel names the orgs a Forge run goes between** and, per
  object that lost rows, the status codes the target answered with.

## [1.40.0] - 2026-09-30

Forge can show its graph as a table and clone directly, and every line it
writes says how many rows an object lost.

### Added

- **Forge shows its graph as a table past 25 objects**, by the
  `sandforge.forge.graphView` setting (auto, graph, table) and a Graph/Table
  switch on discovery, review and execution.
- **Clone directly** runs discovery and execution from the start, without
  stopping on the discovery and review screens.

### Fixed

- **Forge's held-back, failed-whole and skip lines say how many rows failed**,
  as the totals and the audit count them.
- **A cancelled removal counts in the running total** and stays offered for
  what it did not reach.
- **An activated contract is deleted as it stands**, keeping its item prices
  with it when it stays, and a reload's purge counts as purged what the org
  took along after refusing it.
- **The AI chat sends alternating turns** and keeps each unconfirmed
  conversation until its own confirmation.

## [1.39.12] - 2026-09-30

Forge's metadata review names what the target lacks, and the output channel
says how each Forge step ended.

### Fixed

- **Forge's metadata review names an object the target org lacks**, or could
  not describe, and compares the others, where one missing object failed it
  whole.
- **The output channel says how Forge's discovery, run and metadata review
  ended**, with their counts, where it said only that they started.

## [1.39.11] - 2026-09-30

A removal that left records can be run again for what is left, and keeps with
an activated order what the org will not delete under it.

### Fixed

- **A removal that left records can be run again for what is left**, in Forge
  and Frozen, with or without the records changed since.
- **A removal keeps an activated order's products and actions with it** when
  the order stays, rather than sending deletes the org refuses, and names the
  files the org attached to the records it deleted.
- **Re-verify of a Frozen load a removal took part of** says how many records
  it left, and to remove them or reload.
- **A Forge run that skipped an object whole ends partial or failed**, rather
  than a success.
- **Claude Sonnet 5.5 can be chosen as the AI model**: it is told not to think
  before answering, as the other models are.

## [1.39.10] - 2026-09-29

A cancelled Frozen load says a removal takes it back, and Forge's audit entry
names the objects a run skipped.

### Fixed

- **A cancelled Frozen load says a removal takes it back**, with what it
  created, and Re-verify's refusal of a load that stopped part way says to
  reload or remove it first.
- **The Frozen load looks up the catalog the target holds on a line of its
  own**, which says what it linked, or why a read failed.
- **A Forge run's audit entry names the objects it skipped whole**, for a
  failed parent or an object the target takes no insert of, and the Audit
  Trail page shows them.
- **A Forge object's line counts the rows it held back with its failures**,
  as the run's totals and its audit entry do.

## [1.39.9] - 2026-09-27

The Frozen load names each of its phases in words, and Forge's audit entry
counts the rows a run held back.

### Fixed

- **The Frozen load names each phase in words** in every locale, where its
  badge printed the phase's code.
- **A Frozen reload ends its reference data line** once its reads are done,
  and reading the mapping of earlier loads and a pilot's root folder each
  have a line of their own.
- **A Forge run's audit entry counts the rows it held back as failed**, as
  the run's totals do.

## [1.39.8] - 2026-09-25

The AI chat keeps each answer with its conversation, and every Forge and
Frozen line ends, whatever stops the run.

### Fixed

- **An AI answer stays with the conversation its question was asked in**, and
  the page says so when another one is open; only a question's own answer or
  error ends its wait.
- **A Forge email object whose emails all wait for their task** ends when the
  run stops before them, those emails counted as not sent.
- **A Frozen step that fails ends its line with the reason**: the entry
  guards, the alignment, the required-fields check, the placeholders, pass 2,
  the statuses, PersonContact and the purge.
- **A Forge run's audit entry counts what a cancel kept from the target**, as
  Frozen's does.
- **The AI chat takes one question at a time in a conversation**, and a model
  name with spaces around it is read without them.

## [1.39.7] - 2026-09-25

The AI features ask Claude Sonnet 5, and an object a cancel stops reads as
stopped wherever its run is shown.

### Changed

- **The AI features ask Claude Sonnet 5 by default**, and Settings names the
  model configured.
- **An AI answer refused, cut off or empty** fails with a message in the
  editor's language instead of reaching the page, and a chat question that
  failed is not sent again with the next one.
- **The webview merges its classes with tailwind-merge 3**, the version made
  for Tailwind 4; vsce 4, esbuild 0.28 and Vite 8.3.1 build it.

### Fixed

- **A Forge or Frozen object a cancel stops while it is written reads as
  stopped**, with what it never sent, on the graph, its tiles and the load list.
- **The Forge graph keeps its height** on discovery and during the run, and
  its objects stay clear of the minimap, as Autopilot's stay clear of its
  minimap and legend.
- **Statuses are named in the panel's language** in Forge's results, table
  and object detail, and in Seed's progress; Forge's columns sort by them.
- **A Frozen load ends every line it opens**: an object whose write fails says
  why, and pass 2, the statuses and a reload's purge say what a cancel kept.
- **A Forge run cancelled midway is recorded as partial** in the audit trail,
  and a Frozen entry counts the rows a cancel kept back.

## [1.39.6] - 2026-09-25

The webview is built with Tailwind 4 and runs on the current versions of its
libraries; every page renders as before.

### Changed

- **The webview's styles are built with Tailwind 4**, their theme in one
  stylesheet, and every page renders as before.
- **Charts, icons, translations and dates run on Recharts 3, lucide-react 1,
  i18next 26 and date-fns 4.**
- **The Forge graph is laid out by dagre 3**, which may order the objects of a
  row differently.

### Fixed

- **A cancelled Forge or Frozen run says what each object wrote**, the emails
  that waited for their task and the price book entries included.
- **A Frozen load cancelled before an object's turn** no longer counts that
  object as failed.
- **Seed and DataOps check the cancel before every batch**, and Seed sends no
  failed batch again after it.

## [1.39.5] - 2026-09-25

A cancel stops every write that has not gone out, and the command-line tools
read and delete everything they are asked to.

### Fixed

- **A cancel stops every write that has not gone out**: a write's first
  batch, a batch the target failed on, a Bulk API job not yet opened, and a
  Frozen object's rows once its relations were looked up.
- **A Forge object the cancel stops says what it wrote**, and the updates that
  give invitees their flags stop with the run.
- **Forge's execution shows the API calls made so far**; the plan, QuickSync
  and Autopilot say their counts are estimates.
- **Autopilot's review takes the keyboard back** when a run is refused or its
  confirmation declined.
- **Forge says why each held-back row is not written**, and rows read again
  under a late order keep only those its status needs.
- **The sync command reads every row of an object**, not the first 200, and
  every command reads every page of a query.
- **The cleanup command deletes more than 200 records**, and the clone command
  prints every group of errors.

## [1.39.4] - 2026-09-25

A wizard ignores a second Enter while it waits, and Forge follows a catalog
further.

### Fixed

- **A second Enter never starts an unreviewed run**: while a wizard's Next
  waits, the keyboard stays on it, then moves to the step that comes.
- **Autopilot announces its scan and its plan**, and the keyboard moves to its
  run when it starts.
- **Forge's plan and preview card say their API calls are estimates.**
- **Forge: a product sold only by held-back lines is held back with them.**
- **Forge: records read before a parent that came late are read again under
  it**, and a category brings its parents up the tree.
- **An invited contact keeps its flag** when the target refuses only its
  answer, and the refused field is named.
- **The clone command counts its record-type lookup**, and the frozen command
  prints the PersonContact links.

## [1.39.3] - 2026-09-25

The webview runs on React 19; every page renders as before.

### Changed

- **The webview runs on React 19**, with zustand 5, framer-motion 13 and React
  Flow's maintained package, @xyflow/react 12.
- **A few icons are redrawn** by lucide's newer set, with the same meaning.

## [1.39.2] - 2026-09-25

The webview is built with Vite 8 and payloads are validated with zod 4; every
page renders as before.

### Changed

- **The webview is built with Vite 8**, its pages and styles unchanged.
- **Payloads are validated with zod 4**, which parses without eval in the
  webview, as its content security policy requires.

## [1.39.1] - 2026-09-25

Seed Clone writes only where it previewed, and Production Guard is told what
a Forge run can really write.

### Fixed

- **Seed Clone runs against the orgs it previewed.** Selecting another org
  after the preview sets it aside, and the extension refuses a run that names
  no preview, one it no longer holds, or one made for other orgs.
- **Seed Clone warns before Execute** when the target requires a lookup the
  source does not have, shows that its preview is being prepared, and keeps
  the wizard when an error is dismissed.
- **Seed Clone's Next runs the clone** instead of opening an empty step, and
  the source is asked only for the fields it has.
- **Production Guard is told what a Forge run can write**: the objects it
  writes, at most their capped counts, the related records it adds besides,
  and "unknown" when nothing counted them.
- **Forge counts the API calls a run makes**; an estimate says it is one.
- **The Review plan tab stops showing zeros** for a starter template, and a
  node card's count survives the progress throttle.
- **The clone command reads every page of a query**, not the first 2 000
  records.

## [1.39.0] - 2026-09-25

A Frozen load can be taken back, a stopped Forge run can write the rest, and
every module says what it wrote, held back or could not write.

### Added

- **Take back a Frozen load** from the Frozen page or the command line: the
  records it created go, the ones it only linked stay, and earlier loads can
  be taken back one by one. Not yet run against a real org.
- **Write the rest of a failed or stopped Forge run** over what the first run
  wrote.
- **The Load tab says why**: failed records grouped by reason, what a
  reload's purge took and could not take, and the links a load left empty.

### Fixed

- **Forge: a stopped run says what it wrote** and offers a way out; its
  progress, log, clock and result survive leaving the screen, and it reads
  Stopped, not Completed.
- **Forge: an abort is never lost**, even during Production Guard's
  confirmation, and a second run waits for the first to finish.
- **Forge: what you leave out stays out.** Unchecked or excluded objects are
  held back with their cost shown in Review, and so is every row that needs
  one of them.
- **Forge: no lines lost at smaller caps**, and a product clone brings only
  the categories its own assignments name.
- **Forge: activated orders at the default cap bring their items** and are
  activated again.
- **Forge: the catalog is read again** for what later records name, and a
  price book the clone leaves out brings no price.
- **Forge: starter templates say their counts come with discovery**, and the
  clone command says what its graph numbers count.
- **Frozen: a reload purges only what earlier loads created**, dated by the
  org's clock, and a load that fails part way keeps what it created named.
- **Frozen: a refused or cancelled reload purges nothing it should keep**, and
  orders a stopped reload set to Draft get their status back.
- **Frozen: a load leaves out what the target refuses**, carries the prices a
  pilot needs, and keeps matching the standard price book when price books
  are excluded.
- **Frozen: verify names a changed or moved dataset folder** before anything
  else.
- **Rows the platform writes itself are left to it**: an email's task and an
  event's or task's contact, in Forge, Frozen, Sync, Seed and Autopilot. An
  invited contact keeps their answer.
- **Seed Clone orders by what both orgs have in common**, breaks cycles with a
  second pass, says when a clone was cancelled, and needs both orgs before its
  preview.
- **Updates send the duplicate-rule header** in Sync, DataOps anonymization,
  compliance erasure and cleanup.
- **Live Operations and the Forge cards add up every write** of an object.
- **A cancelled run that wrote nothing is recorded as stopped** in Forge,
  Frozen and CSV import.

## [1.38.2] - 2026-09-24

Forge and Frozen clone what a record really holds, and report it in numbers
that add up. Checked on a real pair of sandboxes.

### Fixed

- **An opportunity clone with product lines works at the default settings.**
  Its prices, products, price books and selling models now come whatever the
  object cap; before, the lines were refused.
- **Results count the clone, not the tables it came from**: a run of 272
  records reads "272 of 272", where it read "272 of 4315".
- **A read that fails is named**, not counted as a whole table of failures,
  and the rate never looks complete when an object could not be read.
- **A feed item is written when its own parent is**: one failed parent object
  no longer skips every feed item of the run.
- **Tracked changes are left to the platform** by every module that copies
  feed items — Forge, Frozen, Autopilot, Sync and Seed's clone — and reported:
  the platform writes them itself and refuses a copy.
- **Order actions come with their orders.**
- **The catalog is read after the records put off to the end**, for the
  prices and products only they name.
- **A clone from a price book or a product** brings the other books and
  products its lines name.
- **A line brings the prices of its own currency**, not every currency's.
- **Full-table runs write required parents first.**
- **The plan breaks each cycle where the run does**, and says when one cannot
  be broken.
- **A run cancelled in the middle of an object counts what it wrote**, and the
  rows still waiting for their key.
- **A removal cancelled part way no longer blocks the next one.**
- **A dry run says what the target would refuse**, as a real run does.
- **Reference data is matched by name** even where the target refuses inserts.
- **Objects with nothing to clone are no longer listed as errors**; the clone
  command says why each object was skipped and folds empty tables into one
  line.
- **A dry run with files says why the file lookup failed.**
- **The Skipped card counts objects**, and the Reports page counts the records
  a run read.
- **A polymorphic orphan's parent** is looked for in its own object.
- **Frozen dossiers read their scope both ways**: one opportunity's went from
  23 records to 249, its quotes, orders and prices included, at any cap.
- **A Frozen load links the selling model the target already holds**, and
  carries the options its prices need.

## [1.38.1] - 2026-09-24

Opportunity clones and run removal, hardened on a real pair of sandboxes.

### Fixed

- **Opportunity clones bring their products.** Prices were refused and orders
  stayed unactivated.
- **Each currency keeps its own price** in multi-currency orgs.
- **Large catalogs** no longer overflow a request when standard prices are
  read.
- **Discovery keeps required lookups**, whichever side of the relationship it
  reads first.
- **Full-table runs write past a failed optional parent**, leaving that lookup
  empty and reported.
- **Records written before a failed call are kept**, and the lookups they owe
  are filled in.
- **More orders get their status back**: after an upsert, a failed call, or
  when fetched as a parent. Drafts left by a cancel or a failure are listed.
- **Second-pass counts** report every lookup left empty.
- **File copy stops before writing** when the files cannot be looked up; the
  size field keeps only what you finished typing.
- **Run results** open one report at a time.
- **Removing a run** leaves what a colleague adds meanwhile, gives the orders it
  set to Draft their status back, and dates the run by the org's clock.

## [1.38.0] - 2026-09-23

Forge copies files on request, and opportunity clones were hardened on a real
pair of sandboxes.

### Added

- **Forge copies files, on request**: the Salesforce Files and attachments of
  cloned records. Off by default; each file up to 10 MB by default, 35 MB max.
- **An anonymizing run copies files only if you accept** that they go as they
  are, since their content cannot be anonymized.
- **The files' total is checked against the target's file storage** before
  anything is written. A dry run lists them; removing the run removes them too.
- **`sandforge-clone` gains `--files`, `--max-file-size` and `--files-as-is`.**

### Fixed

- **A clone no longer writes a file's content as its URL.** Other fields holding
  file content, such as a quote's generated document, are left empty and named.
- **An opportunity clone brings only the catalog its lines use**, not whole
  price books, and keeps quote and order lines priced from other books.
- **Catalogs sold under selling models clone**: their prices are no longer
  refused.
- **Prices are written before the lines that use them**, and an opportunity
  after its account, whichever object discovery meets first.
- **Activated orders and contracts clone**: written as drafts, they get their
  status back once the run has written everything.
- **A record whose optional parent could not be written is still written**,
  with that lookup empty, and the run lists every lookup it left empty.
- **Large scoped clones no longer overflow the query URI.**
- **Removing a run goes in one pass**, root included; activated orders go back
  to Draft first, and dates come from the org's clock, not this machine's.
- **The Forge dependency graph works from the keyboard** and with a screen
  reader: a node's name selects it.

## [1.37.0] - 2026-09-23

Forge can take back what it cloned, and Cancel stops what it cancels.

### Added

- **Remove the records a Forge run created**, from its history entry, even for
  a failed or cancelled run. The Production Guard is consulted.
- **A removal never touches records the run only linked to**, nor what a later
  record depends on, and keeps records changed since unless you include them.
- **The removal is audited, and its result lists per object** what was deleted,
  already gone, kept or refused, with Salesforce's reason.
- **Every write run shows in Live Operations** and Cancel there stops it: Forge
  runs, record clones, CSV imports and Frozen loads join Sync and Seed.

### Removed

- **The Settings category of configuration profiles**, which exported nothing:
  SandForge's settings are VS Code settings, which Settings Sync carries.

### Fixed

- **Record-scoped clones keep every child**, as does Frozen extraction; some
  were dropped without a word.
- **Cancel stops what it cancels**, between objects or batches of 200, and a
  cancelled upload over 200 records is aborted before Salesforce processes it.
- **Cancelled operations say cancelled** everywhere they are shown. Failed or
  cancelled Forge runs, failed plans and comparisons no longer stay "running".
- **Two windows no longer undo each other's saves.**
- **Configuration profiles carry Forge templates** into the project the import
  is made in, adding what it lacks or replacing it when overwrite is chosen.
- **Names count as personal data**, so Forge anonymizes them, quick-start
  templates included. The GDPR template keeps a phone's last four digits.
- **An unreadable stored date reads as unknown** instead of breaking a screen;
  a schedule's is planned again, not run at once, as is one set for 2054.
- **Compare shows what a deployment creates as an addition**, not in red under
  a minus, and the Deploy tab uses the same labels as the diff views.
- **Compare's risk level is translated**, and a pipeline's Compare step names
  the org that holds each difference.
- **A wizard shows one step at a time**; screen readers name Seed's field rules,
  favourite stars, side-panel status icons and what Compare's counts count.
- **A hidden Monitor reads no org**: auto-refresh waits until the panel is
  shown again.
- **Errors stay until you dismiss them**, including the extension's own.
- **The command-line tools read a usable token** where the Salesforce CLI now
  redacts it; `sandforge-clone --dry-run` prints what each object would receive.
- **`sandforge-clone --upsert` counts an updated record as updated**, and
  `sandforge-monitor` no longer gives a sandbox production's creation date.
- **Translations read as native text**; Japanese uses Salesforce's own terms
  for org and field.

## [1.36.0] - 2026-09-23

Forge anonymization works, checked against a real org: until now a clone
carried the source's personal data whatever the toggle said.

### Fixed

- **Forge anonymizes what it clones**, parents included, with the methods
  picked in Review; emails stay valid. `sandforge-clone --anonymize` works.
- **Sync keeps renamed, constant and formula fields**, which it lost.
- **A sync schedule runs once however many windows are open**; one whose run
  is still going is skipped, not failed.
- **Compare's risk score, severities and reasons read "removed" and "added"**
  the right way round, and the reasons are translated.
- **The shipped CCPA, HIPAA and Sandbox Scrub templates run in DataOps**; an
  anonymization writes only the fields it masks and is no longer refused.
- **A seed that wrote nothing, or was refused, says failed**, a partial one
  says partial, and a refused record keeps every error.
- **The Seed wizard describes each object only once.**
- **Cancel stops a Compare step**, and a backup cancelled from Live Operations
  is not retried.
- **The audit trail is complete**: a failed Forge run's counts, upserts split
  into created and updated, and every refusal with its code.
- **Imported orgs no longer store a redacted token**, now that `sf org list`
  hides tokens; the web sign-in confirms the org just logged in to.
- **Counts agree with their number everywhere**: no more "1 records".
- **Errors stay until read** and more of them are translated; the Production
  Guard dialog names the tier it asks about.
- **Schedules read in the panel's language**, and a cron with no run within a
  year is refused.
- **An aborted Forge run is announced to screen readers**, the confirmation
  field takes focus, and the Grappe page opens its setting.

## [1.35.0] - 2026-09-23

The last "coming soon" screens now work, and no write to an org runs without
its Production Guard.

### Added

- **Compare deploys what differs, validated first.** Only a passed validation is
  deployed, after the Production Guard; a production target is refused.
- **A validation shows each component's status and the failed tests**, and
  profiles and permission sets are marked as not deployable.
- **`sandforge-compare --validate`** runs a validation from the command line.
- **Real-time sync.** Sync's Real-Time tab applies the source's Change Data
  Capture events to the target, and says where to enable objects not published.
- **Real-time conflicts** follow your strategy or wait in the Conflicts tab;
  deletes apply only when enabled, and a session resumes where it stopped.
- **Pipelines start on a schedule, in its time zone, or on a sandbox refresh**,
  once however many windows are open.
- **A pipeline schedule runs while VS Code is open**; a start missed while it
  was closed is recorded, not run late.
- **DataOps → Compliance** lists fields holding personal data, finds a person's
  records by email, name or phone, exports them, and erases them once confirmed.
- **DataOps → Cleanup** recommends stale records, children missing a parent and
  duplicates, and deletes only what it recommended, after a dry run.
- **Forge templates**: Save as template keeps a run's configuration; the
  Template tab lists, applies, renames and deletes them.
- **Forge plans from a prompt**: the AI tab turns one into the root object and
  query discovery takes, checked against the org, and runs only on a click.
- **Sign in with a JWT or the device flow.** SandForge never opens the JWT key
  file; the device flow shows the code and the page to approve it on.

### Fixed

- **No write runs without its Production Guard**; deployments, real-time
  sessions, erasures and cleanups are audited with the guard's decision.
- **Autopilot keeps its links**: children keep their parent, record types are
  matched by name, and setup and metadata objects are not copied as data.
- **Sync's update and delete runs now write**; they wrote nothing.
- **A sandbox re-imported after a refresh keeps its entry**, and an unknown
  status no longer reads as completed.
- **A sandbox no longer shows production's creation date as its own.**
- **A restore asks first** when the org answers with another id than the one
  backed up.
- **Org pickers name each org by its type**, and the anomaly scan and the
  failed-jobs count say the bound they read within.

## [1.34.0] - 2026-09-23

Five more "coming soon" screens now work, pipeline steps run, and every seed the
wizard offers can start.

### Added

- **The audit trail and the lineage, in Reports**: every write run's outcome,
  Production Guard decision, counts and data flow per object, blocked runs too.
- **The audit trail keeps no record id, field value or error text.**
- **DataOps Quality tab**: a read-only scan of up to ten objects for fill rates,
  empty required fields, duplicates by key and records not modified for N days.
- **Seed relations**: children get parents from the run or the org, spread per
  parent over a range or by a ratio. `sandforge-seed` takes `--relation`.
- **Pipeline steps that run**: Backup, Compare, Pre-check and Notification.
  Steps that write to an org stay refused, since nobody is there to confirm.
- **Pipeline runs check each step's configuration first**; Cancel stops a run,
  and the history lists each step with its result.
- **A scheduler agenda**: the Scheduler tab lists sync schedules by the day
  each next runs, with the Sync tab's actions.
- **Anonymization templates of your own**, saved from the rules on screen and
  applied like the shipped ones.
- **Compare can leave out managed packages** (`--exclude-managed` in the CLI),
  and says when nothing differs.

### Fixed

- **Every seed the wizard offers can start**, with two to four objects, with
  Account or Contact, and with default numbers that fit their fields.
- **A seed relation that finds no parent skips its child** and reports it,
  instead of saying "success".
- **Autopilot links what the target already holds**: duplicates, the standard
  price book and direct account-contact relations. Refusals keep their code.
- **Autopilot starts Order and Contract as Draft** and sets their status last.
  A duplicate's id is read from a French answer, in Forge and Sync too.
- **The anonymization template view shows its rules**, not ": " for each.
- **A pipeline payload without variables no longer fails**, a step timeout over
  24 days is refused, and the API Limit Monitoring template's condition works.

## [1.33.0] - 2026-09-23

Compare reads what it compares, SandForge notices a sandbox refresh, and an org
of unknown type is guarded as production.

### Added

- **SandForge notices a sandbox refresh**, even one completed while VS Code was
  closed: it says so, lists it, and drops what it kept about the old org.

### Changed

- **Compare reads the content** of what both orgs hold, so ids and dates alone
  no longer count as changes.
- **What Compare cannot read is "not compared"**, with the reason, and never
  lets the risk card say "safe".
- **An org of unknown type is guarded as production**: every write asks, or
  refuses, as it does for production.
- **Monitor's storage panel says what it lists**: records by object, not data
  storage use.
- **Dates and numbers follow SandForge's language**, not the editor's, and
  counts agree with their number in all six languages.
- **The sidebar loads less**: script 408 → 346 kB, stylesheet 73 → 25 kB.
- **Help starts with Forge** and has sections for Autopilot, Migration and
  Reports.

### Removed

- **Compare modes that could not run.**
- **Automation's pause**, which could never resume.

### Fixed

- **Scratch orgs are imported**, and an org's name no longer stands in for its
  edition.
- **Monitor's lists say when they stop at a bound**, error logs are counted
  exactly, and trends and the health score use limits the API returns.
- **Monitor's org bar shows the API version, namespace and creation date**, not
  a login date that was always "now".
- **Automation runs each step once**, skips the branch not taken, honours false
  conditions and timeouts, and records a run that ran out of time.
- **Automation conditions compare by their value's type** and are checked before
  a run starts; the canvas works with a keyboard and a screen reader.
- **Forge links what the target already holds**: the account-contact relation
  Salesforce creates, and a duplicate the target does not name, found by key.
- **The second pass no longer waits for records no copy writes**, which every
  clone reported as unresolved.
- **A declined CSV import or clone no longer stays listed as running.**
- **After a sandbox refresh, a frozen dataset reloads from nothing**, and
  verification no longer reports every record of the new org missing.
- **The sandbox refresh trigger card says why it starts nothing.**
- **Screen readers hear SandForge's language**; unnamed controls have names, and
  Autopilot's live counts and Forge's finished run are announced.
- **A welcome page path card no longer ends onboarding** unless "Don't show
  again" is ticked, and a language that fails to load says so.
- **More text is translated**: Compare's deployment advice, Sync history's
  relative times, and the messages shown when the extension does not answer.

## [1.32.0] - 2026-09-23

Frozen Dataset works end to end between two real sandboxes; Automation no
longer reports work it did not do, and Compare and Monitor do what they say.

### Added

- **`sandforge-frozen`, `sandforge-compare` and `sandforge-monitor`**, headless
  runners for Frozen Dataset, Compare and Monitor.
- **Forge and Seed clone link a record the target names as a duplicate**, so
  children keep their parent; the result counts linked and unnamed ones.
- **Record types you cannot use are caught before writing**: Forge, Seed clone
  and Autopilot hold the object back and name the fix; Sync uses your default.
- **`maxNodes` and `excludedObjects`** in the Frozen Dataset configuration: how
  far discovery reaches, and which objects a dataset leaves out.
- **A frozen dataset shows its coverage**: objects reached, whether discovery
  hit its cap, and objects read without the date bound or left out for files.

### Changed

- **Light themes, everywhere**: every status and category colour comes from
  the theme.
- **Copies leave `AppUsageAssignment` alone**, which the platform refused on a
  quote.
- **Every upsert waives duplicate rules**, Forge's and the DataOps restore's
  included.

### Fixed

- **Frozen Dataset selection works on a real org**: roots are judged on their
  own records; an uncovered combination says why, an empty selection says so.
- **Frozen extraction reads what a dossier needs**, so orders keep their
  products, and an object without `CreatedDate` no longer stops it.
- **Objects carrying files the rules do not keep are left out and named**,
  instead of frozen empty and refused at load.
- **Frozen load writes what it was given**, in order, including standard prices
  and activated orders; a record type you cannot use is dropped and listed.
- **Every required field left empty is listed before anything is written**,
  where the load used to create placeholders and then stop.
- **Frozen reload purges what the last load wrote**, activated orders and
  prices included.
- **Frozen verification can pass on an org that is not empty**, and no longer
  fails on objects that refuse `COUNT(Id)`.
- **No Automation step reports work it did not do**: a pipeline with a step that
  cannot run is marked and refused. Delay waits, and stops on cancel or timeout.
- **Monitor reads what it shows**: storage, custom object counts, the instance
  name, API limits, each org's own alerts and every error-log entry.
- **An unreadable health signal says "unknown"**, not "healthy, 100", and
  Monitor's statuses are translated.
- **Compare compares what it says**: permission sets, reports, dashboards and
  email templates; "select all" diffs, and it no longer gives up at 30 seconds.
- **A restore brings back a record deleted since the snapshot**, from the
  recycle bin, with its id.
- **Refusals keep their status code**, so a French org's duplicate is
  recognised.

## [1.31.0] - 2026-09-22

DataOps, first run against a real org: a backup that stopped short no longer
passes for a complete one.

### Added

- **`sandforge-backup`**, a headless DataOps runner, takes, lists and restores
  snapshots; its restore never deletes and asks first unless told not to.

### Fixed

- **A backup that stopped at its bound says so**: up to 2,000 records per
  object, 500 on production. The run warns and the listing shows it.
- **A backup is no longer reported failed when pruning old ones fails**; the
  pruning warns and retries on that org's next backup.

## [1.30.0] - 2026-09-22

Autopilot, hardened on its first run against a real pair of orgs.

### Added

- **`sandforge-autopilot`**, a headless Autopilot runner.

### Changed

- **Autopilot and Sync never write a blank row** when the target's describe
  comes back empty.

### Fixed

- **An Autopilot plan holds the objects asked for**, not everything a lookup
  reaches, such as `User`, `Profile` or `UserLicense`.
- **A plan no longer walks into history, feeds and shares**, which the platform
  cannot insert.
- **Autopilot sends only the fields the target will take**, leaving out those
  it lacks; every object used to be refused.
- **Autopilot leaves an unresolved lookup empty** instead of writing the source
  id, so the record is no longer refused over that one field.
- **Autopilot waives duplicate rules**, so contacts are no longer refused as
  duplicates.

## [1.29.0] - 2026-09-22

Seed, hardened on its first run against a real org.

### Added

- **`sandforge-seed`, a headless Seed runner.** `--object Account:5` builds its
  field rules from the org's describe, so it writes what the panel would write.

### Fixed

- **A seed that would write nothing is refused** instead of reported as a
  success: an object asking for records must name a field to fill.
- **A seed stops before writing the children of an object that wrote none**,
  instead of filling the org with records attached to nothing.
- **A field the org lacks is left out** instead of every record of the object
  being refused; the result names what was dropped.
- **Duplicate rules no longer refuse seeded records.**

## [1.28.0] - 2026-09-22

Sync, hardened on its first run against a real pair of orgs.

### Added

- **`sandforge-sync`, a headless Sync runner.** It runs Sync the way the panel
  does, without the editor.
- **The object cap can be raised from the panel.** Discovery stops at fifty
  objects; a cut-short graph now says to raise the cap and discover again.

### Fixed

- **A sync sends only the fields the target will take.** Without a field
  mapping, every record of every object was refused.
- **Duplicate rules no longer refuse a sync's records**; a unique index still
  does.
- **A lookup to a record the target lacks no longer loses the row.** It is
  written again without its lookups; the result names what was dropped.

## [1.27.1] - 2026-09-19

Accessibility fixes in the AI panel and the Autopilot graph.

### Fixed

- **A conversation in the AI panel and its delete control are native buttons**,
  now announced to screen readers.
- **The Autopilot graph controls' container no longer reads as interactive**,
  and its border follows the theme.

## [1.27.0] - 2026-09-19

An Opportunity that carries products now clones completely: account, price
book, products, prices and line items.

### Added

- **Standard prices are carried.** The standard price book is matched on both
  sides, never by its localised name, and its prices go in before custom ones.

### Fixed

- **The standard price book is no longer cloned**: each run added a second
  "Standard Price Book" to the target.
- **A price book is sent one entry per product.** A second entry for the same
  product was refused, taking the line items with it.
- **Write order follows the lookups a record cannot be written without.** The
  same clone no longer fails on one run and succeeds on the next.
- **Three fields the describe calls nullable are treated as required**,
  `OpportunityLineItem.PricebookEntryId` among them.
- **A lookup left empty at insert is filled in as soon as it can be**, so line
  items are no longer refused while their opportunity lacks its price book.
- **Two tab bars answer the arrow keys**, Home and End; disabled tabs are
  skipped, and each bar is a single stop in the tab order.

## [1.26.1] - 2026-09-19

### Changed

- **`STANDARD_PRICE_NOT_DEFINED` is explained**: a product needs a standard
  price before it can be priced in a custom price book.
- **`INVALID_CROSS_REFERENCE_KEY` on a record type is explained**: the target
  does not let the running user use that record type.

### Fixed

- **A scoped read no longer pulls rows the write is bound to refuse**, such as
  entries of a price book the run will not create.
- **The side panel's status dot and the Forge card follow the theme**, and keep
  their contrast on a light theme.

## [1.26.0] - 2026-09-19

Record-scoped clones, hardened on runs between two real sandboxes.

### Added

- **`--list-objects` in the clone CLI** prints every object discovery reached,
  with its row count and depth, and stops before reading anything.

### Changed

- **A record-scoped clone reads every row before writing the first**, so an
  object reached only through its own children is written before them.
- **Discovery no longer loses a required parent to the node cap**, headless
  runs included, going past the cap up to twice its size.
- **Children of a parent the target already holds are no longer skipped.** The
  parent is still reported as failed, since its rows were not written.

### Fixed

- **The side panel shows it is loading** instead of "No org connected" until the
  extension answers.
- **The module you are on looks selected** in the side panel, and screen readers
  announce it as current.
- **The org list closes on Escape and on a click elsewhere.**
- **A favourite can be removed from the Favourites list**, whose rows now match
  the Modules rows in height and corner radius.
- **A long module name truncates** instead of pushing the star off the row.
- **Every row in the side panel shows a keyboard focus ring.**

## [1.25.5] - 2026-09-18

### Changed

- **Discovery reaches a required parent before it runs out of room**, going
  past the fifty-object cap, up to twice it.
- **The clone CLI takes `--max-nodes`** to raise the fifty-object cap when its
  summary prints `TRUNCATED`.
- **Known limitation:** a clone of an Opportunity that carries products still
  does not complete.

### Fixed

- **An object reached only through a descendant is no longer read as empty**:
  the price book of a cloned opportunity is no longer skipped.

## [1.25.4] - 2026-09-18

### Fixed

- **Line items send `UnitPrice` without `TotalPrice`**; sending both failed each
  one. The discovery cap can still leave out their `PricebookEntry`.
- **`--owner-map` works for owners who do not exist in the target**, the case
  it is for; those records were written with no owner.
- **The second pass no longer reports failures for records written correctly**
  because of a lookup, such as `OwnerId`, to an object no module clones.

## [1.25.3] - 2026-09-18

### Changed

- **The repository runs on Node 24** instead of 22.

### Fixed

- **The Forge record field has a label** a screen reader can read.
- **Duplicate rules no longer refuse a clone.** Account clones were refused
  with `DUPLICATES_DETECTED`; a unique index (`DUPLICATE_VALUE`) still refuses.
- **A lookup to an object no clone creates is dropped**, not the record:
  `OwnerId` becomes the running user unless an owner mapping says otherwise.
- **The headless clone CLI can authenticate**; every run used to end in
  `INVALID_AUTH_HEADER`.

## [1.25.2] - 2026-09-18

### Fixed

- **Autopilot's Live Stats update as each node finishes**, instead of staying
  at zero until the run ends. A failed node counts the records it wrote.

## [1.25.1] - 2026-09-18

### Fixed

- **No module offers to copy an object the platform will not create**, such as
  `User`, `RecordType` or `Profile`; Autopilot no longer tries to insert users.
- **Autopilot also leaves them out of an explicit selection**, like a saved
  configuration.

## [1.25.0] - 2026-09-18

### Fixed

- **The Organizations page no longer crashes** on an org stored by an older
  version.
- **Forge node cards fill in their counts during the run** instead of showing
  zero, or "size not measured", throughout.

## [1.24.2] - 2026-09-17

### Changed

- **An object is described once per org, not once per step**, and reused for
  five minutes: a Quick Sync no longer describes everything twice.

### Fixed

- **Each object of a sync keeps its own field mappings**: the mapping step lets
  you pick the object, and an unmapped one is copied field for field.
- **A Forge node says when its size is unknown** instead of showing zero
  records and fields.

## [1.24.1] - 2026-09-17

### Fixed

- **A built-in Forge template asks for the record it clones from** and will not
  start without a valid one. It used to clone whole tables into the target org.

## [1.24.0] - 2026-09-17

### Fixed

- **A built-in Forge template asks for the record it clones from** and will not
  start without a valid one. It used to clone whole tables into the target org.
- **The panels are styled again.** 1.23.0 shipped without its stylesheets, so
  the whole product showed as unstyled HTML.
- **A sync with no field mapping copies each record as it was read**; it used
  to send an empty record for every row.
- **Quick Sync and ten built-in templates insert** rather than upsert on a
  source `Id` that matched nothing, so running Quick Sync twice inserts twice.
- **An upsert without an External ID field is refused before the run**, with
  two ways out; the wizard starts with no key.
- **The auto-mapper follows the run's field-type rules**: it no longer proposes
  a mapping the run refuses, nor declines one the run accepts.
- **A failed run shows why** in its history detail.
- **A run that fails partway reports the objects it wrote** and its real
  duration.
- **A Sync draft falls back to what the page offers** instead of reopening on
  a direction or mode it no longer offers; every run from it was refused.
- **Quick Sync no longer syncs an added parent twice.**
- **Quick Sync no longer suggests parents it cannot create**, such as `User`,
  `Profile` or `RecordType`; adding users ended the sync.
- **Sixteen labels show text instead of their translation key**, in the
  Autopilot graph and in Sync history and schedules.
- **The welcome screen no longer repeats its greeting** as the first step's
  heading.
- **Forge no longer shows the previous run's progress** when a new run starts
  after an abort or a failure.
- **A skipped object no longer leaves Forge running forever.**
- **Forge's progress and time remaining count skipped and failed objects as
  finished**, so a completed run reaches 100%.
- **Graph node counts are translated**: "records", "fields" and "cloneable" were
  always in English.
- **The extension no longer installs its test files**, as 1.23.0 did.

## [1.23.0] - 2026-09-17

### Changed

- **Breaking:** username/password and browser login accept only Salesforce
  login hosts. For another host, such as `na1.salesforce.com`, run
  `sf org login web --instance-url <url>`, then add the org with SFDX Import.
- **Breaking:** `sandforge-cleanup` no longer sweeps insurance objects by
  default; name them in `--objects` when a clone wrote them.
- **AI:** Anthropic is the only provider; another one set in `settings.json`
  leaves AI off. A failed run's fix suggestion comes from the built-in error
  table even with AI off, once, as a notification in VS Code's display language.
- **AI token budget:** `sandforge.ai.tokenBudgetMaxPerSession` defaults to
  200,000 tokens. Changing an AI setting, the limit included, no longer
  restarts the count; "SandForge: Reset AI Token Budget" does. VS Code warns at
  80% and when requests are refused.
- **Forge:** Vlocity package objects are left out of a clone, and the AI tab is
  disabled as coming soon.
- **Seed:** a dry run is refused instead of answering an empty success, and a
  large seed sends at most 1,000 Ids and 1,000 errors per object to the page.
- **Automation** says what runs: only a manual run starts a pipeline, only
  Delay and Condition steps act, and the rest are marked coming soon. Finished
  runs reach History.
- **Automation:** "Run Last Pipeline" is now "Open Pipelines", and the templates
  that promised a dry run or an incremental sync are now Migration Pre-flight
  Check, Data Migration Check and Checked Sync.
- **Organizations:** production orgs are listed first, and JWT and Device Flow
  are marked Coming soon. The alias set in SandForge wins over `sf alias set`:
  rename orgs from the edit dialog, whose unused safety tier select is gone.
- **Renamed:** Compare's Permission Matrix and Drift Dashboard are now
  Permission Presence and Org Settings Drift, and "SandForge: Open Grappe" now
  reads "Open Grappe (partition progress)".
- **Performance:** Monitor runs its refresh calls together, Frozen Dataset no
  longer blocks the extension on disk, an idle window no longer calls
  Salesforce every 30 seconds, and Forge describes each object once per org,
  so a field just added on the target can take up to five minutes to show.
- **Telemetry** records errors locally and sends nothing, and now says so: the
  Settings counter reads "Diagnostic events recorded", and the output channel
  shows its records as readable lines instead of raw JSON.
- **Help, guides and the Marketplace listing** describe what ships: a sync
  cannot be undone, and CLI import and browser login need the Salesforce CLI.

### Removed

- **Breaking:** Sync's "Target to source" direction, which wrote source to
  target anyway, is gone; a configuration asking for it, or for incremental,
  delta or CDC mode, is refused. To copy the other way, swap the two orgs.
- **Sync:** the Real-Time and Conflicts tabs are gone, and so is the Manual
  conflict strategy: a saved configuration using it reopens on Source wins.
  Attachment, ContentVersion and Document are no longer offered or accepted.
- **"SandForge: Cheers!"** is no longer in the Command Palette.

### Fixed

- **Sync:** a WHERE filter can only filter. A clause past it, such as the
  `LIMIT 1` that copied one record and reported success, is refused before the
  run, in Clone, Frozen Dataset and Autopilot filters too.
- **Sync:** a field that cannot hold its value stops the run before anything
  is written, and transform rules keep what you type and leave `Id` and the
  external ID alone.
- **Sync:** a Save button stores a configuration for schedules to run; the
  Schedules and History tabs fill, exports say where they went, and a scheduled
  run can be cancelled and says how it ended.
- **Grappe:** Sync reports to it only at or above
  `sandforge.grappe.autoActivateThreshold`, at a cost of one API request per
  object, and an Autopilot run opens and closes under one id.
- **Forge:** record-scoped clones with more than 600 children run to the end,
  as does Frozen Dataset extraction; records get the target org's record type;
  Business Hours and Operating Hours match however many rows they hold.
- **Forge:** a SOQL query's WHERE clause filters its object, on Discover and
  Reuse last graph; Back or a new discovery stops the running one at once;
  Select All and Deselect All act on the rows the search shows.
- **Forge:** the Errors panel explains the errors it recognizes in six
  languages, results name the objects cut short at 50,000 records or 500 pages,
  and parent fetching skips the objects discovery skips.
- **Forge command line:** documented as two scripts run with `pnpm exec tsx`
  from a checkout. A bad flag exits 2 before any org is contacted, `--owner-map`
  works, and master-detail fields read as in the wizard.
- **Seed:** the Quick Seed templates run, wizard fields open on rules the run
  accepts, and Faker methods are picked from a list; an unknown one is refused
  before the first insert.
- **Seed values:** personas reach every object, values fit their field, and AI
  fills text fields only, never leaving one blank.
- **Seed:** Quick Seed shows its progress, Stop stops your own run, Save as
  template works and saved templates open, and the clone wizard reports a
  failure at once, in your language.
- **AI:** a new API key works once saved, turning AI off stays off, a failed
  call is one request instead of three, a repeated failure asks the model once,
  and messages point to Settings > AI > API key.
- **AI drafts:** a pipeline draft in a markdown fence loads its steps, an empty
  one is refused with a reason, NL2SOQL accepts parent-child subqueries, and AI
  personas keep only what Seed can generate.
- **Monitor:** the anomaly scan runs on any object, Other object… included, and
  the Compare, Autopilot and Sync reads that shared its query are fixed with it.
- **Monitor:** trends cover the 7 days they claim and the 30-day button is
  gone; governance rules with no reading show as not measured; Org Health Check
  counts failed jobs and error logs.
- **Monitor:** Live Operations cancels the Seed and Sync runs it lists and
  offers no pause, Active Sessions name the user, acknowledged alerts show in
  the history, and recent jobs show their age and sort on the Created column.
- **Organizations:** edits are saved and survive a re-import or reconnect, an
  expired org offers Try Reconnect, a missing Salesforce CLI message stays up
  with an install link, and Open Org in Browser works from the Command Palette.
- **Connections:** an org or a Salesforce CLI that never answers no longer holds
  up startup or its caller, and operations recovered from the last session wait
  for the network.
- **Frozen Dataset:** warns when `SANDFORGE_FROZEN_SALT` is not the dataset's
  salt, and a reload that cannot read its mapping stops instead of loading the
  records twice.
- **DataOps and Migration** say what they do: a backup is a full snapshot of
  Account and Contact, restored whole; Create Template is disabled as Coming
  soon; Migration's Run writes to the target org.
- **Production Guard:** the confirmation names every object a run writes to and
  no longer states a record count nobody measured.
- **Home and onboarding:** the recommended action opens its screen ready to go,
  Connect org no longer ends onboarding at step 1, and What's New shows only
  your version's highlights.
- **Panels:** answers, progress and errors reach only the request that asked, so
  another run no longer moves or aborts yours; a refused request fails at once,
  in its own panel only; a crashing page leaves navigation working.
- **Runs:** closing or reloading the window aborts running syncs, seeds, CSV
  imports, Frozen Dataset and Forge runs and DataOps backups, and a failed or
  aborted clone is no longer recorded as completed.
- **Bulk API jobs** share one cap of five per window, whichever run opens them;
  a write that would open a sixth stops with an error.
- **Languages:** German gets its umlauts and Spanish and Portuguese their
  accents; SandForge follows VS Code's display language until you choose one,
  and a language that fails to load is reported.
- **Accessibility:** text reaches readable contrast on seven VS Code themes,
  dialogs keep focus and close on Escape, progress bars are named and announced,
  org pickers show status by shape, and reduced motion is respected.
- **CI examples:** the cleanup step is always a preview, org stages run only
  when a record Id is set, failed GitLab and Azure runs are reported, the Azure
  clone waits for the quality gates, and pnpm comes from the repository's pin.

### Security

- **Login credentials go only to Salesforce login hosts.** Browser login passes
  only the host to the Windows shell and refuses a URL with a path, query,
  fragment, port or credentials.
- **AI:** Salesforce Ids in a failed run's message become `<id>` before it
  reaches the model, SandForge's own refusals are not sent, and
  `sandforge.ai.errorResolution` turns the sending off.
- **DataOps masking** keys fake personas and `preserve_format` values with the
  anonymizer's salt, so they can no longer be matched across installations or
  traced back by trying candidates. The shipped templates carry no salt: a
  record keeps its fake values within a window and gets new ones in the next.
- **Hardening:** sync configurations keep only known keys and a single-field
  upsert key; panels load only the webview bundle; Forge checks object names
  before requests; CI examples no longer leave auth URLs on the build machine.

## [1.22.0] - 2026-09-15

Things that said they worked: each is now done, refused out loud, or gone.

### Changed

- **Breaking:** the AI token budget is enforced: 50,000 tokens by default, about
  a dozen exchanges. Raise `sandforge.ai.tokenBudgetMaxPerSession` or reload.
- **AI:** the `sandforge.ai.model` description names every AI feature it sets.
- **Docs** now say Sync is one-way, only Automation's Delay and Condition steps
  execute, and there are no scheduled runs, real-time sync or audit trail.
- **Smaller package:** VSIX 2.08 MB → 1.81 MB, translations 642 KB → 499 KB.

### Removed

- **AI:** failed-job diagnosis. No screen could start it, yet with AI set up it
  could run anonymous Apex in an org without a confirmation dialog.
- **AI:** module suggestions and AI personas, which no screen requested. Seed's
  own personas are unaffected.
- **Sync:** configuration fields that ran anonymous Apex before and after a
  sync. A configuration that still carries one is refused.
- **Sync:** `dryRun`, a dry run it never performed. `true` synchronised for real
  and is now refused; `false` is still accepted.
- **Seed:** the field step's suggest button and validation-rule warning strip,
  which nothing could fill.

### Fixed

- **Exports:** a refused export, such as a DataOps backup over the size limit,
  shows an error instead of a confirmation.
- **DataOps:** restore and anonymization report a partial or failed result when
  Salesforce rejects records, with a sample of its errors, and notify you.
- **Errors:** each error reaches the request that caused it; a Sync, CSV import
  or Clone no longer takes another request's error as its own.
- **Confirmations:** a typed confirmation starts empty every time, instead of
  reopening already armed after the page closed it.
- **Monitor:** the critical-jobs band flags Apex jobs that stopped progressing,
  and shows "unknown" rather than "all clear" when it has no data.
- **Monitor:** the critical-jobs band links to Setup › Apex Jobs, where aborting
  works, instead of an abort that always failed.
- **Monitor:** the anomaly scan reads the object you pick, not only Account, and
  says when a run finds nothing or fails.
- **Compare and Monitor:** schema advice and the anomaly scan work with AI off
  and no key stored.
- **AI:** one budget meters every AI call; the assistant's gauge turns amber at
  80%, and a refused Seed call falls back to Faker data.
- **AI:** a saved conversation continues after a restart or an AI setting
  change, with its full history; deleting one removes it from storage too.
- **AI:** a failure shows its reason in the conversation, ready to copy; one
  from another panel no longer appears there.
- **AI:** a failed operation is explained once, not once per open panel; a known
  Salesforce error gets a built-in answer without contacting the provider.
- **AI:** turning AI off stops every AI feature at once, and turning it back on
  restores them, without reloading the window.
- **AI:** natural-language SOQL uses the fields of up to five objects you name,
  rejects a draft with an unknown field, and says when it could not check.
- **Seed:** a persona's AI-generated fields receive its instruction again,
  editable in the configuration step.
- **Seed:** a built-in persona's ranges, value lists, prefixes and locales reach
  the generator, and digit masks such as SIRET get digits instead of the mask.
- **Seed:** product names, IBANs with valid check digits and ISO 9362 BICs
  replace lorem sentences.
- **Seed:** an unimplemented faker method stops the run before any record is
  written, naming the method.
- **Sync:** a configuration's `orderBy`, such as one imported from SFDMU, sorts
  real runs; it accepts only field names with ASC/DESC and NULLS FIRST/LAST.

## [1.21.0] - 2026-09-10

The end-to-end suite runs again, and every fix below is a bug it found.

### Fixed

- **The compliance report no longer crashes on open** after an Autopilot run.
- **Compare's Permission Matrix, Snapshots and Drift Dashboard render**
  instead of taking down the page; a bad answer is an error, not an empty view.
- **Conflict resolution no longer carries choices onto the next record**, where
  Apply could write one record's values onto another.
- **Real-time sync uses the conflict strategy you pick**, not always
  `source_wins`; where objects disagree, it falls back to manual resolution.
- **Stopping a real-time stream stops the right one** when two are running, and
  a single pushed event is no longer dropped.
- **Forge's record-per-object cap has an accessible name**; screen readers no
  longer announce just "combo box".

## [1.20.0] - 2026-09-09

Reports stops apologising and starts reporting.

### Added

- **Reports works**: the Executions tab and success rates come from Forge and
  Sync run history, with no call to your org. Each report exports as JSON.
- **Copy an error in one click** from any banner; long and multi-line errors are
  no longer clipped.
- **Search your orgs** once you have more than five; the Organizations panel no
  longer stays blank during the initial load and CLI import.

### Fixed

- **Forge refuses an unreadable record id on the spot** instead of sending the
  run, and Enter starts discovery from the record field.
- **A failed Forge discovery shows its error** instead of leaving the previous
  graph on screen, where it could be run as the new one.
- **Failures come first**: failing job groups and breached governance rules sort
  to the top, and each job filter shows how many jobs it keeps.
- **Error messages carry the Salesforce error code**, such as `DUPLICATE_VALUE`,
  and `MULTIPLE_API_ERRORS` lists the errors it holds.
- **The Settings save button shows only on the tab it saves.** "Reset to
  defaults" asks first and restores the default language.

### Security

- **The critical advisory in the shipped VSIX is closed**: `websocket-driver`
  (critical) and `form-data` (high) are pinned to patched versions.

## [1.19.0] - 2026-09-09

Buttons that told you they had worked, and had done nothing.

### Changed

- **Monitor no longer asks the org the same question twice**, and a refresh that
  overruns its limit stops instead of spending more API calls.
- **Forge's preview caches the org's object list** instead of re-downloading
  1–2 MB for each corrected record id.
- **A large clone's result table scrolls** instead of freezing the tab.
- **Configuration is no longer rewritten for nothing**, as Monitor's polling did
  every thirty seconds.
- **The walkthrough has a button on every step**, and "Open Org in Browser" is
  gone from the command palette, where it could only fail.
- **More of the UI is translated**: Grappe settings, the restricted-mode
  warning, empty states, "coming soon" badges and Monitor's Auto button.

### Fixed

- **"Pipeline saved" waits for the save**; a rejected one no longer shows green.
- **An AI-generated pipeline reaches the canvas**, and a refusal says why.
- **Installing a marketplace template installs its steps**, not an empty
  pipeline under its name.
- **Migration's "Run" shows a result or an error**; it used to show neither.
- **A failed sync is recorded in the history**, so it can be re-run.
- **A production seed's confirmation shows the real record count**, not 1, so
  volume thresholds can trigger.
- **A DataOps error no longer ends another operation still running**, such as a
  restore, with the wrong message.
- **A rejected request fails** instead of waiting out a 30-second timeout.
- **A new attempt clears the previous result**: a failure no longer shows above
  the last run's success.
- **Disconnecting an org drops its token** instead of keeping it until shutdown.
- **Compare's Deploy tab and Seed's relations editor say they are unbuilt**,
  instead of "No data" and an empty relation row that was never sent.

## [1.18.0] - 2026-09-09

The repository is public, and the release that opens it repairs Forge.

### Changed

- **The repository is public**, so the listing's links no longer answer 404:
  [github.com/StephaneBerthoz/sandforge](https://github.com/StephaneBerthoz/sandforge).
- **The extension activates on startup**, so scheduled syncs survive a restart
  without first opening a SandForge panel.
- **The Marketplace listing** has revised categories and keywords, and its
  opening image shows the current product.
- **The in-app help no longer lists a CDC sync mode**, and a sync template no
  longer promises attachments that Sync does not transfer.
- **Grappe is described as it works**: Seed, Sync and Autopilot activate it;
  it splits the reporting, not the work.

### Fixed

- **Forge clones objects with more than 200 records**, instead of failing them
  and skipping their whole subtree.
- **A Forge clone no longer stops at 2,000 records per object** while reporting
  success; a run that hits its record or page limit says so.
- **DataOps Restore works, for the first time.** Fields nobody may write are
  skipped and reported; one you may not write still refuses the restore.
- **"Preview anonymization" no longer anonymizes the org.** It says a simulation
  does not exist yet, and Apply asks you to type a confirmation.
- **A failed org connection shows its error** and keeps what you typed, instead
  of closing the form as if it had worked.
- **A pipeline over 30 seconds is no longer reported failed** while it runs.
- **A failed Forge run can be re-run immediately**, not blocked as a duplicate
  for an hour.
- **An expired Salesforce session recovers on its own**, with no window reload.
- **Forge discovery reports an object it could not read**, with the org's
  reason, instead of dropping it silently.
- **Reports says it has no data** instead of showing zeros.

### Security

- **Production Guard judges a sync's real operation and objects**: a delete-mode
  sync against production is no longer checked as a one-row upsert.
- **Restoring a backup goes through Production Guard**, and can no longer target
  an org other than the one the backup came from.

## [1.17.0] - 2026-08-13

A new icon, and a round of accessibility and translation fixes.

### Changed

- **New icon**: fire in a hearth replaces the anvil in the Marketplace and the
  activity bar.

### Removed

- **The `sandforge.grappe.maxWorkers` setting**, which promised parallelism the
  product does not have. Nothing read it.

### Fixed

- **Inputs have names for screen readers**; sortable headers and clickable rows
  have keyboard paths, focus rings are back, and ARIA labels are translated.
- **The record id you type on Home reaches the Forge form.**
- **Grappe's empty state points somewhere useful**, not to Forge, which cannot
  produce a Grappe run.
- **The French UI and Marketplace description have their accents back.**
- **AI error resolution answers the question**, instead of "Unable to determine
  root cause." for every failed operation.

## [1.16.0] - 2026-08-13

Faster backups, and a Marketplace listing whose images load.

### Changed

- **A backup no longer slows down every setting change and startup.** Records
  now go to files; existing backups stay restorable, with nothing to migrate.
- **The screenshots show the product you get**: four modules, with real content.
- **The Marketplace images load**; all six were broken.

## [1.15.0] - 2026-08-13

This release finishes things the codebase had already built.

### Added

- **The Restore button runs a restore**; it sent nothing before.
- **Your backup list appears**, with its counters, instead of staying empty and
  showing an error after 30 seconds.
- **Forge's results list each created record's new Id** against its source Id.
- **An imported SFDMU config can be run**, after you choose which orgs to use.
- **Forge recipes are saved in `.sandforge/forge-templates.json`** in your
  workspace, ready to commit and share; existing ones migrate on first use.

### Changed

- **Forge SOQL mode says it ignores your `WHERE` clause** and caps a run at 200
  records per object, where it was unbounded.
- **The Marketplace icon gains a strike spark**; the activity-bar icon does not.
- **Frozen Dataset coverage selection** no longer repeats a full schema
  discovery for every candidate root.

### Security

- **An arbitrary code-execution path is removed**, with the plugin feature it
  backed, which had no interface.
- **Opening an org in the browser requires an HTTPS instance URL**;
  `javascript:` and `file:` URLs got through before.

## [1.14.0] - 2026-08-12

Controls that looked like they worked, and did not.

### Changed

- **Breaking:** a `hash` anonymization rule without a salt now fails. Add a
  `hashSalt` to affected rules.
- **Docs** mark what is not built: Grappe does not auto-activate, Reports has no
  data feed, and four of the six DataOps tabs are previews.
- **Frozen Dataset coverage selection** no longer replays a full schema
  discovery per candidate root: several hundred describe calls on a large org.

### Removed

- **The Sync "Mode" dropdown**: every run was a full sync, whatever you chose.

### Fixed

- **DataOps backs up and anonymizes the org you selected**, not the first in
  your list, and shows the target before you click.
- **Cancel stops a clone, CSV import or Frozen Dataset load.**
- **Seed and Sync show real progress**, instead of bars stuck at 50% and 0%.
- **Connecting an org no longer freezes the panel for 30 seconds**, and OAuth
  web login no longer wipes what you typed.
- **A failed Monitor query shows an error**, not an empty result.
- **Forge Review's "Plan" tab loads**, and a failed plan shows as a failure, not
  an endless spinner.
- **Sync History, Sync Schedules and Settings → AI show labels**, not raw keys.
- **The Real-Time tab no longer claims a live stream** that does not exist.

### Security

- **The `hash` anonymization method uses keyed HMAC-SHA256.** Its old values,
  written to your org, were reversible.

## [1.13.0] - 2026-08-12

### Changed

- **Breaking:** a `hash` rule without a `hashSalt` now fails. Add a salt to
  affected rules.
- **Extension activation is roughly twice as fast.**
- **Activity-bar and Marketplace icons are redrawn**; the activity-bar mark is
  larger and centred.

### Fixed

- **Forge runs.** "Execute Forge" only switched screens and nothing was written;
  a backend failure now shows in the log stream.
- **Abort stops a Forge run**, which used to keep writing to the target org.
- **Transient Salesforce errors are retried again**, `UNABLE_TO_LOCK_ROW` and
  `REQUEST_LIMIT_EXCEEDED` included.
- **Selecting an org reaches the extension**; it was ignored before.

### Security

- **`hash` anonymization uses keyed HMAC-SHA256.** Its old values, written to
  your org, were reversible.
- **Client identity is gone from all public artifacts**, this changelog included.

## [1.12.0] - 2026-08-12

### Fixed

- **Monitor storage breakdown works again.** The card stayed empty on every
  refresh on older API versions.
- **Monitor recent deployments work again.** Every org answered "sObject type
  not supported".
- **Monitor sandbox refresh** no longer errors in a loop on sandbox orgs; the
  panel simply shows no events there.
- **Forge discovery in template mode starts**, using the selected template's
  saved record or SOQL input.

## [1.11.0] - 2026-08-11

### Changed

- **The sidebar loads faster and uses less memory.** It ships its own 377 KB
  bundle instead of the 1.8 MB panel bundle, without the diagram-only styles.

## [1.10.0] - 2026-08-11

### Changed

- **Every webview is about 440 KB lighter.** Only English is built in; the five
  other languages load when picked.

### Fixed

- **The selected org is kept everywhere.** A Monitor or panel opened after
  picking an org in the sidebar or status bar shows that org, not the first.
- **Monitor health-score card** no longer overflows narrow panels.
- **Monitor header keeps the org alias readable**; the action buttons wrap to
  their own row.
- **Governance header and Jobs filter buttons** wrap on narrow panels instead
  of overflowing.

## [1.9.0] - 2026-08-11

### Added

- **Forge discovery shows live progress** (objects scanned, queue) instead of
  looking frozen for 30 to 90 s on large orgs.
- **The AI provider status banner gets its data**: breaker state, cooldown end
  and error kind.

### Removed

- **The Organizations tree view.** The launcher dropdown (active org, safety
  tiers, open in browser) is now the single place for orgs.
- **The back-pressure badge**, which always showed a false "normal".

### Fixed

- **Operations queued by a crashed session** run at startup once the org is
  reachable, instead of waiting indefinitely.
- **Picking an org in Monitor or the org manager** carries over to the status
  bar, sidebar and other panels.
- **Migration imports** refuse files above 50 MB and accept valid Windows paths
  whatever the drive-letter case.
- **A Monitor error** no longer shows up in another Monitor panel open at the
  same time.

## [1.8.4] - 2026-08-11

### Fixed

- **Auth self-heal uses a live token** from `sf org auth show-access-token`:
  a "Connected" org could reject the stored one. Older CLIs work as before.

## [1.8.3] - 2026-08-11

### Removed

- **The CI badge** is gone from the Marketplace listing. No functional change.

## [1.8.2] - 2026-08-11

Org-session fixes, and SandForge now follows the sf CLI's default org.

### Added

- **Starts on the sf CLI's default org.** When no org is selected yet, the
  registered org matching the CLI's `target-org` is selected.

### Fixed

- **Self-heal uses the org's current instance URL**, so a sandbox refresh or a
  My Domain change no longer ends in `INVALID_AUTH_HEADER`.
- **Org counters no longer tick down one by one** during the startup check.

## [1.8.1] - 2026-08-11

### Fixed

- **Duplicate orgs are pruned at startup.** Entries left by early builds showed
  twice in org lists and kept "Authentication expired" loops going.

## [1.8.0] - 2026-08-11

Every overlay, trigger and crash report now works in the panels, and dead code
leaves the bundle.

### Changed

- **Smaller webview bundle**: unreachable code is gone (27.6 KB, 6.2 KB
  gzipped) and the animation library no longer ships whole.
- **Durations in Scheduler, Sync History and Audit Trail** use the common
  format.

### Fixed

- **Webview crash reports** reach the extension and are logged to the output
  channel; they were dropped.
- **The `sandforge.cheers` easter egg works**: Konami code, command, or seven
  clicks on the logo.
- **Welcome and What's New** open only in the panel that triggered them, not in
  every open panel.
- **Forge execution shows live progress.**

## [1.7.0] - 2026-08-11

Registered orgs are checked at every launch, so an expired session is refreshed
before your first operation.

### Added

- **Org check at startup** (`sandforge.orgs.validateOnStartup`, default
  `true`), with each org's status shown live in the sidebar and org pickers.

### Changed

- **Marketplace page** carries the full README: all 14 modules, five
  screenshots, the FAQ and the complete configuration reference.

### Fixed

- **Token self-heal** checks a CLI token with a real API call before storing
  it; a stale token no longer overwrites the stored one.
- **A stale sf CLI store is reported**: the error says the CLI needs
  re-authentication instead of retrying a known-bad token.

## [1.6.0] - 2026-08-11

Messages that were silently dropped now arrive: Sync tabs, Forge run controls
and onboarding.

### Changed

- **Docs**: the FAQ marks the cron scheduler as coming soon and no longer lists
  `sandforge.grappe.enabled`; the walkthrough reflects Anthropic-only AI.

### Fixed

- **Sync tabs work again**: history, schedules, CDC and conflicts no longer
  spin forever or lose reruns, exports, schedule saves and resolutions.
- **Forge pause, resume and abort work.** Before, the destructive run went on
  untouched.
- **Declining a Seed production confirmation** no longer hangs for 120 s.
- **Welcome and What's New are no longer lost on first open**, and are marked
  seen only once shown.
- **What's New shows in module panels.**
- **The sidebar follows the configured language**, and updates live when it
  changes in Settings.
- **In-app Help lists the real shortcuts** (Ctrl+1..9/0, G+key chords, Ctrl+K)
  in all 6 languages.
- **Marketplace listing images and links resolve** now that the repository is
  public; a static version badge replaces the retired ones.

## [1.5.0] - 2026-08-10

Features shipped earlier but invisible in production now reach you.

### Added

- **Keyboard shortcuts, the command palette and the welcome overlay** work in
  panels and the sidebar, and reduced motion is honored there.
- **The sidebar receives live updates**: recent operations and org changes.
- **Extension manifest in all 6 languages**: command titles, view names,
  walkthrough steps and setting descriptions.
- **Marketplace listing**: badges, a Q&A tab on GitHub Discussions, a
  `Testing` category, the FAQ and module screenshots.

### Changed

- **Error messages are capped in size** instead of listing thousands of schema
  issues.

### Fixed

- **A failed offline replay no longer loops forever** with two or three
  notifications per cycle; it is dropped and the failure reported.
- **Seed failures show at once** instead of timing out after 120 s, and a
  failed seed is no longer reported as completed.
- **A late error from an older Forge preview** no longer wipes the current one.
- **The chosen language is kept**: saving settings no longer resets it to
  English. The Welcome page offers all 6 languages.
- **QuickSync** no longer shows a permanent spinner after a panel reload.

## [1.4.0] - 2026-08-10

Hardening after 1.3.0: a safer offline queue, recent-operations panels that
fill in, and docs brought in line.

### Added

- **Offline queue notifications** when an operation is queued, replayed or
  fails to replay.
- **Recent operations** (Home, sidebar, status footer) show real activity; they
  were always empty.
- **`sandforge.openReports`**: every module now has its own command.
- **Keyboard shortcuts for every module**, as chords and Ctrl+number.
- **German, Spanish, Japanese and Brazilian Portuguese** in the Settings
  language selector.

### Changed

- **Seed runs are no longer replayed after a network failure**, to avoid
  duplicate records: you get a retry hint. Sync still replays automatically.
- **Operations queued while online run right away** instead of waiting for a
  reconnection that may never come.
- **Reduced motion** is respected everywhere.
- **Docs** list all 14 modules, mark the Automation scheduler as coming soon
  and state the Node 22 requirement everywhere.

### Fixed

- **The Welcome "don't show again" checkbox** is honored.
- **A failed sync** is no longer notified as completed.
- **QuickSync** no longer restores a permanent spinner after a reload mid-run.
- **Forge record previews** keep the latest answer; a stale one no longer
  replaces it.
- **Open in Browser** no longer fails on a malformed stored instance URL.
- **A crash in a panel or the sidebar** no longer leaves it blank.
- **Sizes, relative times, estimates and progress bars** cope with invalid
  values.

## [1.3.0] - 2026-08-10

The listing tells the truth and navigation reaches every module; new
Organizations view, Get Started walkthrough and SFDMU import.

### Added

- **Organizations view** in the sidebar: every org with its type icon, a
  refresh action and Open in Browser (`sandforge.openOrgInBrowser`).
- **Get Started walkthrough**: connect an org, first Forge clone, monitor
  limits, explore settings.
- **Migration page** (`sandforge.openMigration`) turns an SFDMU `export.json`
  or a CSV or JSON file into a Sync config to review. The file is only read.
- **A command for every module**: `sandforge.openSeed`, `sandforge.openSync`,
  `sandforge.openAutopilot`. No route falls back to Monitor any more.
- **Live operations tracker** shows seed and sync runs, manual or scheduled,
  with real progress.
- **Offline resilience**: seed and sync runs that fail on a network error are
  queued and replayed when the connection returns.
- **The chosen language survives reloads** and applies at once, with no English
  flash at startup.
- **German, Spanish, Japanese and Brazilian Portuguese translations** are
  complete.

### Changed

- **Extension bundle about 118 KiB smaller**: the Anthropic SDK loads only on
  the first AI call. AI stays off by default.
- **`ctrl+shift+r` and `ctrl+shift+a`** work only inside the SandForge view,
  not globally.
- **Virtual and untrusted workspaces** are declared unsupported.
- **Favorites now survive reloads.**

### Removed

- **The `sandforge.monitor.persistTimeSeries` setting** and unused Settings
  fields.
- **The misleading `Formatters` Marketplace category.**
- **Local tooling state and already-bundled source folders** no longer ship in
  the VSIX.

### Fixed

- **Monitor auto-refresh fires.**
- **Webview crash reports** are sent; they never were.
- **Closed panels are released** instead of piling up until the extension
  stops.
- **Marketplace listing**: homepage and issue links no longer 404, and the
  description no longer claims real-time CDC or several AI providers.

## [1.2.12] - 2026-08-06

### Changed

- **No longer a preview release** on the Marketplace.

## [1.2.11] - 2026-08-06

### Fixed

- **The Forge walkthrough GIF shows** on the Marketplace listing.

## [1.2.10] - 2026-08-03

### Changed

- **Both READMEs open with a "first clone in 2 minutes" Forge walkthrough**,
  with an animated GIF.
- **Shorter Marketplace page**, with docs links that work from it.

## [1.2.9] - 2026-08-03

Expired credentials heal themselves, real errors replace fake timeouts, and
every module says what it is for.

### Added

- **Expired sessions recover**: SandForge refreshes the token once through the
  sf CLI and retries; otherwise it tells you how to reconnect.
- **Every module's empty state** gives its job and numbered first steps. The
  Welcome page offers three paths: Forge from a record, Seed, Frozen replay.
- **Autopilot works end to end**: scan, compliance, plan, execute and report,
  with live progress; concurrent runs no longer share pause and skip.
- **Manual retry** replays a failed sync from history.
- **The status bar shows the selected org** and its connection status.
- **Production Guard covers Forge and Autopilot writes**: tier check, audit log
  and confirmation on production targets.

### Fixed

- **An org gone from the config no longer stays selected**, which left Forge on
  its empty state and Monitor timing out.
- **QuickSync works end to end**: suggestions, relationships, preview and run.
- **Real errors show** everywhere instead of `timed out after 30000ms`.
- **Monitor refresh** gives up on a stalled org after 25 s.
- **The Abort button aborts.**
- **The Telemetry settings tab** shows and saves the real setting.
- **Autopilot tier colors** apply.
- **Long bulk operations** (sync, seed, clone, CSV, backup, anonymize) no longer
  show a false failure while still running.
- **The scroll position resets** when you change page.

### Security

- **Every bridge handler validates its payloads.**

## [1.2.8] - 2026-08-03

### Fixed

- **Real errors show at once** (expired connection, unreachable org, SOQL
  failure) instead of a generic `timed out after 30000ms`.
- **Monitor refresh** reports a stalled org with an explicit error after 25 s.

## [1.2.7] - 2026-08-03

A hardening pass and a new module: Frozen Reference Dataset.

### Added

- **Frozen Reference Dataset** (`sandforge.openFrozen`): extract a dataset once
  from a UAT sandbox and replay it identically into refreshed dev sandboxes.
- **Frozen extraction** pseudonymizes deterministically with a never-stored salt
  (`SANDFORGE_FROZEN_SALT`), runs a re-identification check, writes a manifest.
- **Frozen loading** targets sandboxes only, with a pilot mode, per-phase
  progress, a full load report and a read-only check afterwards.

### Changed

- **Smaller extension**: the bundle drops from 6.7 MB to 2.3 MB.
- **AI uses one secret key**, `sandforge.ai.anthropic.key` (older keys are
  migrated), and one default model; `sandforge.ai.enabled` is honored.

### Removed

- **Settings that did nothing**: `language`, `monitor.autoRefreshInterval`,
  `api.timeout`, `api.retryAttempts`, `grappe.enabled`, `grappe.threshold`.
- **Five default keybindings** that shadowed native VS Code shortcuts.

### Fixed

- **Sync schedules run**, up to `sync.maxConcurrentOps` at a time; they never
  fired.
- **Sync history, Seed clone and CSV import, and AI conversations** respond;
  so do diagnose, manual retry, Monitor alerts, seed templates, sync configs.
- **No more total connection lockup** until VS Code restarts: each org has its
  own circuit breaker.
- **Bulk API results are truthful**: records no longer all count as successes,
  and IDs are real.
- **Seed clone and CSV import errors** show instead of a 30 s timeout.
- **Pipelines, governance policies and Compare** get their answers; a pipeline
  save was silently lost.
- **"Show Details"** no longer opens a blank panel.
- **`sandforge.telemetry`** is read, and its status and toggle reflect it.

### Security

- **Shell injection closed** in the web login (alias and instance URL).
- **Path traversal closed** in Migration file imports.
- **Payload validation extends across bridge handlers**; a sync request can no
  longer carry an arbitrary WHERE clause.
- **`safety.requireProdConfirmation` and `safety.auditLogging` are enforced**:
  confirmation on production targets, bounded audit log.
- **Webview listeners check the message origin.**

## [1.2.6] - 2026-05-05

Monitor v2 core and AI integration, plus close-out hardening.

### Added

- **AI:** an AI panel, opened with `sandforge.openAI` or the Bot icon in the
  sidebar.
- **AI:** diagnose investigates with 10 read-only tools (DML refused) and
  proposes up to 5 actions; gated ones offer Approve, Modify or Reject.
- **AI:** Anthropic is the working provider; picking OpenAI or Custom in
  `sandforge.ai.provider` does not crash and answers that they ship later.
- **AI:** after 3 consecutive overloaded answers the provider pauses for
  5 minutes; a status banner counts down.
- **AI:** per-session token budget (`sandforge.ai.tokenBudgetMaxPerSession`,
  default 50000), warned at 80% and enforced at 100%, with a live gauge.
- **AI:** error messages in English and French.
- **Monitor:** metric history per org, kept 7 days within 50 MB, saved to disk
  if you opt in (`sandforge.monitor.persistTimeSeries`).
- **Monitor:** a drift feed of field and permission changes, with filter chips.
- **Monitor:** anomaly detection over a rolling 24 h window, raised as alerts
  after a 6 h warm-up.
- **Monitor:** CSV and PDF report export and a multi-org fleet overview, not
  yet wired to the panel.
- **Forge:** record-scoped clone (first cut): clone a root record and only the
  records linked to it; a dry run queries everything without writing.
- **Forge:** lookups to records that were not cloned are left empty in scoped
  mode, so inserts go through; owners fall back to the running user.
- **Forge:** a second pass fills in lookups left empty to break cycles
  (Account ↔ Contact); those it cannot resolve are reported.
- **Forge:** record types are mapped between orgs by `DeveloperName`.
- **Forge:** an optional per-object record cap keeps dev-sized clones bounded.
- **Forge:** picklist values inactive on the target are dropped instead of
  failing the insert.
- **Forge:** reference data (BusinessHours, OperatingHours) is matched to the
  target's records by name instead of being duplicated.
- **Forge:** objects the target cannot insert into (such as `CaseHistory`) are
  skipped and reported.
- **Forge:** fields the target lacks, and Person Account fields on Business
  Accounts, are left out instead of failing the insert.
- **Forge:** run results list errors per object and stage; discovery says when
  the graph was cut at the node cap.
- **Security policy** (`SECURITY.md`) on how to report a vulnerability.

### Fixed

- **AI shows as available** once an API key is configured.
- **Monitor shows its texts** instead of raw translation keys.
- **What's New shows after each update**; it was stuck on 1.0.0.
- **Forge:** the dependency graph no longer turns most objects into one cycle,
  and parents are planned before their children.
- **Forge:** the run log is capped at 500 entries, so long runs stay light.
- **Sync and pipeline config snapshots** keep dates and other values intact.

### Security

- **AI:** org data reaches the model as untrusted data, guarded against prompt
  injection; API keys are redacted from errors.
- **SOQL injection closed** in the Clone wizard and CLI: object names and WHERE
  clauses are validated.
- **`sandforge-clone --remap-csv`** only writes a new `.csv` file inside the
  current directory.
- **Webview CSP nonces and generated IDs** use cryptographic randomness.

## [1.2.5] - 2026-05-02

Forge hardening, and the `sandforge-clone` CLI on par with the wizard.

### Added

- **`sandforge-clone --upsert`** upserts on an external ID when available, so
  re-runs skip `DUPLICATE_VALUE`.
- **`--expand-orphans`** also clones missing parents, one hop up, so child
  lookups resolve.
- **`--exclude <obj.field>`** (repeatable) drops a field on one object before
  insert.
- **`--owner-map <src=tgt>`** (repeatable) maps a source owner to a target
  user, for owners missing on the target (`INVALID_OWNER`).
- **`--filter`** narrows a clone with a WHERE filter per object (up to 50, 512
  characters each).
- **`--map`** renames fields per object, for schema drift between orgs.
- **The wizard config** takes the same exclusions, owner mappings, filters and
  renames, and can request target row counts before a run.
- **Preflight** shows existing rows in the target for the first 30 objects,
  flagging those above 1000; `--skip-preflight` bypasses it.
- **Every run summary includes the source-to-target ID mapping**;
  `--remap-csv <file>` writes it to a CSV.
- **`--json`** prints a machine-readable summary for CI, mapping included.

### Changed

- **`sandforge-clone` empties lookups to records it did not clone** instead of
  keeping the source IDs.
- **Metadata diff requests** are capped at 100 objects (was 500).
- **Forge scales further**: no stack overflow on deep graphs, a 200 MB schema
  cache cap, and discovery that keeps the extension responsive.
- **Orphan expansion** skips system objects, saving API calls.

### Fixed

- **A cached discovery is no longer reused** after changing the target org or
  clone options.
- **A missing or excluded scoped root** stops with a clear error instead of
  producing a disconnected clone.
- **Orphan expansion** keeps children reached through an expanded parent in
  scope, and no longer spends its budget on misses.
- **Upsert falls back to insert** when no field is safe to match on.
- **The root object is read correctly** from SOQL with nested subqueries.
- **Wizard progress** no longer freezes on stale counts after an abort, and a
  run's final event always arrives.

### Security

- **Forge input is validated**: record IDs, object names, graph size and WHERE
  filters (no comment markers or trailing semicolons).

## [1.2.4] - 2026-04-23

The Marketplace release of "Scale & Complete"; its changes are listed under
1.2.3.

### Added

- **Three Seed modes**: AI Personas (10 industry personas), CSV Import (drag and
  drop, validation), Clone from Org (ordered insert, ID mapping).
- **Real-time sync**: CDC subscriptions, conflict resolution, execution
  history, cron scheduling.
- **Streaming execution** above 10K records, and background operations with
  native notifications.
- **Interface**: pagination, virtual scrolling, loading skeletons, a
  notification center, keyboard shortcuts.
- **Smart Actions on Home** recommend the next action from the org's state.

## [1.2.3] - 2026-03-28

Scale & Complete: three new Seed modes, real-time sync with conflict
resolution, AI personas and streaming execution.

### Added

- **Seed mode selector**: AI Generate, CSV Upload or Clone from Org.
- **Seed CSV Import:** drag-and-drop upload, automatic column mapping with
  manual override, inline validation and a 10-row preview.
- **Seed Clone from Org:** copies records between orgs in relationship order,
  with per-object WHERE filters and self-references such as `Account.ParentId`.
- **Seed Clone from Org:** a table of source to new IDs, exportable to CSV.
- **Seed AI Personas:** 10 industry personas with a 5-record preview and
  editable field patterns, or free-form AI generation.
- **Seed wizard:** skips the Configure step under 5 objects, groups objects by
  category above 20, and offers dismissible help tips.
- **Sync real-time (CDC):** start and stop Change Data Capture per object, a
  live event feed, auto-sync per object with a conflict strategy.
- **Sync real-time (CDC):** reconnects after sleep or wake, and shows
  throughput, lag, counters and uptime.
- **Sync conflicts:** 2-way and 3-way side-by-side diff, per-field or bulk
  resolution, a filterable list and a Conflicts tab with a live count.
- **Sync history:** the last 500 runs, each with details and re-run.
- **Sync schedules:** cron with a visual builder, raw expression and time zone;
  kept across restarts, overdue jobs run once, with notifications.
- **Smart Actions on Home:** counts records on Account, Contact, Opportunity,
  Case and Lead, and recommends one next step ("Just Do It").
- **Streaming execution** above 10,000 records per object, in 2000-record
  chunks with per-chunk progress.
- **Background operations:** long runs detach, can be aborted, and notify you
  when they end while the panel is hidden.
- **Interface:** pagination, virtual scrolling for tables of 10,000+ rows,
  loading skeletons, a notification center, per-object bulk job progress.
- **Keyboard shortcuts** Ctrl+1..6 open modules directly.
- **Error recovery panel** with retry, exponential backoff and skip.
- **Cache cleared on org switch**, so no stale data between orgs.

### Changed

- **Sync page tabs**: Active Syncs, History, Schedules, Conflicts, Real-Time.
- **All new features** are translated into 6 languages.

## [1.2.2] - 2026-03-27

One-click sync and seed flows to populate a Salesforce sandbox.

### Added

- **Quick Sync in three clicks**: pick the orgs, select objects, preview and
  run.
- **Quick Sync defaults**: same-name fields mapped, source to target, full mode,
  source wins conflicts, batches of 200, upsert.
- **Quick Sync preview** estimates record counts and API calls before running.
- **Quick Sync suggests objects**: the 5 most used, and parents (Account when
  you add Opportunity).
- **Quick Seed**: seed in one click from a template gallery, with record counts
  adjustable per object.
- **Seed templates**: Sales Cloud Starter (7601 records), Service Cloud Starter
  (3800), Minimal Demo (350).
- **Sync templates**: Full Account Hierarchy, Opportunities + Products, Cases +
  Attachments.
- **Seed data by locale** in 6 locales with coherent addresses, and
  object-specific ranges such as Opportunity amounts from 5K to 500K.
- **Seed adjusts values to validation rules** (ISBLANK, ISPICKVAL, LEN, REGEX)
  and uses every active picklist value.
- **Sandbox onboarding**: sandbox detection with guidance, and a Welcome wizard
  updated for sandbox orgs.
- **First-step cards** on empty Sync and Seed pages, and a "Populate Sandbox"
  action on Home.
- **Saved sync configurations and seed templates**, and wizard drafts saved at
  every step.

### Changed

- **The Sync wizard** has 6 steps instead of 7 (org and object selection
  merged).

## [1.2.1] - 2026-03-26

Monitor enrichment: live services, alerts and governance.

### Added

- **Five Monitor panels work end to end**: Error Log Monitor, User Session
  Monitor, Apex Log Analyzer, Sandbox Refresh Tracker, Health Check.
- **Alerts**: default rules for API limits, storage and error rates, with
  thresholds and severities, VS Code notifications and a history timeline.
- **Health score** combining every metric, with a trend, in Monitor and on
  Home.
- **More limits**: email invocations, Platform Events, file storage, and a
  sandbox reset countdown.
- **Trends** use real timestamps and export to CSV.
- **Governance rules**: create, edit and delete custom rules, evaluated with
  the alerts.
- **Limits and org info are cached** for 30 s and 5 min.

## [1.2.0] - 2026-03-20

Forge usability and reliability: fixes, polish, performance and accessibility.

### Added

- **Orgs detected automatically** when the extension starts.
- **A button swaps source and target orgs.**
- **Table view** for object lists.
- **Logs kept** across sessions.
- **ETA** for long-running operations.
- **Templates**: create, edit, delete, duplicate.
- **Node search** in the Forge dependency graph.
- **Side panel redesign**: compact mode, better org switcher, collapsible
  metrics.
- **Configurable timeouts** for all API calls.
- **Real Bulk API 2.0 job IDs** in responses.
- **Accessibility**: ARIA roles for tabs, toggle buttons, live output and
  exclusive choices; contrast fixed for WCAG 2.1 AA.

### Changed

- **Faster rendering** of graphs and KPIs; table rows adapt their height.

### Fixed

- **Forge abort, pause and resume** work end to end.
- **Dry run** is honored.
- **Forge templates** resolve their objects dynamically.
- **Reference fields** are handled correctly.
- **Forge wizard checkboxes** respond.
- **Forge dashboard KPIs** are calculated correctly.

## [1.1.0] - 2026-03-19

Stabilization: every module works end to end.

### Added

- **All 8 modules work end to end**: Seed, Sync, Monitor, Compare, DataOps,
  Automation, AI, Autopilot.
- **AI conversations** are kept across sessions.
- **Dashboard refresh** with error recovery.
- **Monitor**: five feature gaps closed.

### Removed

- **Ghost features**: the Grappe sidebar, placeholder modules and dead routes.

### Fixed

- **Bulk API 2.0** is properly wired, with retries and exponential backoff.

## [1.0.0] - 2026-03-17

First public version, published on the VS Code Marketplace.

### Added

- **Six modules**: Seed (AI data), Sync (two-way ETL), Monitor (org health),
  Compare (metadata diff), DataOps (backup, compliance), Automation (pipelines).
- **AI Assistant**: NL2SOQL, error resolver, schema advice and 10 business
  personas.
- **Autopilot**: auto-provisioning with compliance profiles, a dependency graph
  and execution waves.
- **Grappe Engine** processes large datasets in parallel.
- **Production Guard**: 3 safety tiers, CRUD and FLS enforced.
- **Six languages**: en, fr, de, es, ja, pt-BR.
- **Accessibility**: WCAG 2.1 AA.
- **CI on Windows, macOS and Linux.**
- **VSIX size**: 1.07 MB.
