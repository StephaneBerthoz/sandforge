# Forge: Dev Sandbox Quickstart

> **Goal:** clone a real record and the records around it from one org into another, a partial-copy sandbox into your dev sandbox say, in about a minute.

Forge needs two orgs: one that holds the records, and one to fill. With a single empty org and nothing to copy, start with [Seed's templates](modules/seed.md#quick-start) instead. The [Forge reference](forge-reference.md) says what each step below reads, checks, writes and keeps, and what the clone command takes.

<!-- how-to:start: written by scripts/sync-module-howto.mjs from howTo.forge in packages/webview/src/i18n/locales/en.json -->

## How to

1. Pick the Target Org; the Source Org is already the org selected in the side panel.
2. Paste a Source Org Record ID, a SOQL query, or pick ALL for the whole org; click Discover Graph.
3. Untick an object to leave it out of this graph alone; the form lists the choices that stay.
4. Click Continue to Review; with Anonymize everything, Personal data counts companies and texts too.
5. Click Execute Forge; the first line of the results then says what it copied and what failed.

**Tip:** Simulate writes nothing; Rehearse writes a sample and rolls it back; Delete the records this run created is in History.

<!-- how-to:end -->

## Why Forge?

Hand-crafting test data for a dev sandbox takes time. Pick a real record on a partial-copy / full-copy sandbox, and Forge clones it + the related records (Account, Contacts, Opportunities, Cases…) into your dev sandbox with full referential integrity.

What it handles for you ([in full](forge-reference.md#what-forge-handles-for-you)):

- **Record-scoped clone**: only the transitive closure of the root record (1 Case → ~50 records, instead of every row of every related table)
- **RecordType cross-org**: re-mapped automatically by object, namespace and `DeveloperName`: a managed package's record type maps to the same package's, never to the org's own of that name; a record that goes in without one takes what the target gives the user the run writes as, which a simulation says and the results read back ([how](forge-reference.md#the-record-type-the-target-gives))
- **Reference data**: `BusinessHours` and `OperatingHours` mapped by `Name` instead of cloned
- **Person accounts**: written as person accounts where the target has them, and as business accounts by their name where it does not ([how](forge-record-scoped.md#person-accounts))
- **Picklist drift**: a value the target would refuse is replaced by its record type's default or left out, and the results say which
- **Currencies**: a currency the target does not hold active goes in one it does, the amounts converted at the source's rates ([how](forge-reference.md#simulate-a-run))
- **Fields the target does not take**: a record a validation rule of the target refuses on a field it names is written again without that field; a field the target lacks, or hides from the user the run writes as by field-level security, is left out, and Review's **Metadata** row tells the two apart (deploy it, a standard field coming with a feature; or give that user Edit on it). The results say which field and why. Review and the clone's command line also say when the user the source is read as has no View All Data: what that user cannot see is neither counted nor copied
- **Cycle FKs** (Account ↔ Contact): 2-pass insert + UPDATE
- **Required parents outside the graph**: read by id, with what they cannot be written without; "Auto-fetch parents" copies what that leaves
- **Upsert via External Id** (command line only, `--upsert`): re-runs patch existing rows instead of failing on `DUPLICATE_VALUE`, and a field empty in the source keeps the target's value; the wizard always inserts
- **Emails and phone numbers, neutralized by default**: addresses under `.invalid` and fictional phone numbers, so that what the target's automation sends to them reaches no one ([how](forge-reference.md#emails-and-phone-numbers)); a run also reads [whether the target delivers its emails at all](forge-reference.md#whether-the-emails-go-out), and asks first when it does
- **GDPR / PHI presets**: one-click anonymization for Email, Phone, Address, Birthdate (4 starter presets)

## 60-second wizard quickstart

The main Forge journey, end to end — from a real record to a populated sandbox:

```
1. Connect your orgs with the Salesforce CLI import
     → Sidebar → SandForge → Organizations → "Import from Salesforce CLI"
       (lists the orgs the Salesforce CLI holds to tick, production unticked)
2. Open Forge (sidebar), pick the orgs and paste a root record ID
     → the Source Org is already the org selected in the side panel:
       pick the Target Org (your dev sandbox)
     → "Record" tab → input "Record ID or Salesforce URL"
       (e.g. an Account from your UAT org), or a query on the "SOQL" tab
3. Tune the options, on the same form, above "Discover Graph":
     • Depth: "Direct only" / "Deep (5 levels)" / "Custom depth"
     • "Records per object" — cap rows per object (Smart / 10…1000 / All);
       Smart caps nothing of a record's graph or a query's records, and
       Results, a simulation and the confirmation name the objects a cap stopped
     • "Anonymize PII" — on for a source holding real people's data
     • "Skip empty objects" / "Auto-fetch parents"
     • "Keep emails and phone numbers as they are" — off by default:
       every address goes in under .invalid and every phone number as
       a fictional one (see the reference)
4. Click "Discover Graph"
     → Forge walks the relationship graph from your root record
       (Account → Contacts, Opportunities, Cases…)
     → or "Clone directly", to clone as soon as discovery answers (see below)
5. Click "Continue to Review", check the plan, then "Simulate" to see first
   what the run would write and what the target would refuse (see below),
   then "Execute Forge"
     → (Optional) pick an anonymization preset on the Review screen first:
       GDPR — default, GDPR — strict, Healthcare — PHI, Internal test — minimal;
       its Personal data row turns anonymization on or off for the run,
       with no new discovery
     → the "Automation" row says first what the target runs on the
       records: its flows, Apex triggers, processes and workflow rules,
       what of them sends messages or runs after commit, its assignment
       and duplicate rules, and what keeps a flow quiet (see the reference)
     → records are inserted into your target sandbox with their IDs
       remapped (see "Record Id mapping" in the results' detail); a record type
       with no active record type of the same API name on the target
       keeps its source Id, and the SandForge log names it
     → (Optional) tick "Copy the files of the cloned records" on the
       Review screen first (see the reference)
     → (Optional) tick "Checkpoint first", beside "Execute Forge", to be
       able to rewind the objects the run writes (see the reference)
```

The results open on one sentence of what the run copied and how many records failed ([how they read](forge-reference.md#the-results-of-a-run)),
then the failures by object/stage with Salesforce-code → human-friendly explanation + action hint. What counts no
failed record and skips no object — a lookup left empty because its record is
not in the clone, rows the platform writes itself, a check of the target that
could not be made — is listed apart, under **Execution notes**, with the same
hints: no total and no audit entry counts it as a failure.

> In a hurry? The "Template" tab ships starter graphs (Account 360,
> Case Workflow, Lead → Opportunity) and the "Quick start" button skips
> discovery entirely — record counts are then queried during execution.

## Clone directly

**Clone directly**, under **Other ways to start** below **Discover Graph**, runs the discovery and, once it answers, the clone of what it found, without stopping on the graph or on the Review screen: it lands on the execution screen, which says the review was skipped. The run is sent as **Execute Forge** sends it when nothing was changed on Review:

- the objects discovery included, but those a template or a past run put back in the form leaves out, and, with **Anonymize PII** on, the personal fields it selected on each — narrowed to the preset a template or an earlier Review in the panel kept, then to the fields a template kept, if any, and to neither when they were chosen for a run that did not anonymize everything and this one does — each anonymized with the method set for its category. The source org is asked how it classifies the fields first, as on Review, and those it classifies are anonymized too;
- the decisions a template or a past run brought ([Gaps](forge-reference.md#gaps-and-their-decisions)), and what you chose on Review of the same record: the form lists them above **Discover Graph** before the run ([what goes with the next record](forge-reference.md#what-goes-with-the-next-record));
- the email addresses and phone numbers neutralized, unless **Keep emails and phone numbers as they are** is on;
- no file: copying the files is an option of the Review screen;
- no simulation: **Simulate**, on the Review screen, runs one first ([below](#simulate-a-run)).

What the path skips, and what still guards it, is in [the reference](forge-reference.md#clone-directly): every check of [Before the run writes](forge-reference.md#before-the-run-writes) still runs.

## Simulate a run

**Simulate**, beside **Execute Forge** on the Review screen, sends the run as **Execute Forge** would, asking for a simulation. It reads what the real run reads and takes every record through the write stage the real run takes it through — the records held back for want of their parent or for a record type the user the run writes as may not use, the fields the target does not take, the record types and picklist values of the target, the emails and phone numbers neutralized, anonymization, the decisions taken on its gaps — with a writer that writes nothing: no insert, no update, no file. Its counts are what the real run would insert, link, hold back and fail before any write.

It puts no question to you: nothing fires in the target, and nothing is written to hold back. A production target is refused all the same. A simulation is kept neither in **History** nor in the audit trail, which record writes. Its results say it was a simulation and wrote nothing, count the records that **Would be inserted**, and go back to Review with **Back to Review**.

What the target would refuse or change goes to Review as gaps: a picklist value, a field only the target requires, a text or a number too long for its field, a record type the target lacks, a currency it does not hold active, a unique value it already holds. [The reference](forge-reference.md#simulate-a-run) lists what each says and the decisions each takes.

A lookup filter is not among them: which rows it refuses depends on the records the lookups point at in the target and on the user the run writes as, which a simulation does not evaluate. The read of the target's metadata lists each filter of a lookup the run writes as a warning ([reference](forge-reference.md#what-the-target-runs-as-the-clone-writes)), and a rehearsal names the rows a filter refuses ([below](#rehearse-a-run)).

## Rehearse a run

No Salesforce API validates a record without saving it: only a transaction that is rolled back gives the platform's own verdict — its validation rules, its triggers and flows, its duplicate rules, its restricted picklists. **Rehearse**, beside **Simulate** in Review's action bar, gets that verdict on the rows the run would write, and keeps none of them.

Up to 200 rows, every one is rehearsed; past that, one row per object, record type and set of fields given a value. Each call to the target is rolled back whole, and a VS Code confirmation says first what the rehearsal costs and what a rollback cannot undo: platform events published immediately and callouts already made. Each refusal joins the **Gaps** row. [The reference](forge-reference.md#rehearse-a-run) says how the calls are made and what the audit trail records.

## Delete what a run created

The Forge page lists your recent runs under **History**. A run that created records offers **Delete the records this run created**: it deletes from the org the run wrote to the records that run created, and nothing else, children before their parents, into the recycle bin. A record the run linked to because the target already held it is never deleted, and a record changed since the run, or by someone else while it was still writing, is kept unless you tick **Also delete the records changed since the run, and what was added to them since**.

You type the org's name to go on, and Production Guard refuses a production org. A run past the last twenty whose records are still in the org is listed under **Older runs**, with the same removal; one that stopped part way stays in **History**, to be taken up where it stopped. [The reference](forge-reference.md#delete-what-a-run-created) says what a removal deletes, keeps and reports, and how **Sweep first** deletes what the target's automation created for the run. [The FAQ](faq.md#delete-what-this-run-created-what-the-automation-made-or-rewind-to-before-it) says when each is enough, and when only a rewind to a checkpoint is.

## Going further

- [Clone the records a query chooses](forge-reference.md#clone-the-records-a-query-chooses): the SOQL tab clones each record its query returns with what it reaches, its records kept by **Simulate** for the run, and exported with their copies
- [Copy the whole org (ALL)](forge-reference.md#copy-the-whole-org-all): the fourth depth chip clones every object the target can create, or [a sample of it that fits the target](forge-reference.md#copy-a-sample-of-the-whole-org), its roots drawn the newest or the oldest first, in [a window, under a condition or by strata](forge-reference.md#choose-the-roots); what it leaves out, its prudent defaults, its dry run that stops at the gate, and its refusals
- [Save a record as an Apex test class](forge-reference.md#save-a-record-as-an-apex-test-class): the class that creates a record and what its clone takes in a test, personal fields anonymized, from the source org alone and with no target
- [Graph or table](forge-reference.md#graph-or-table): with `sandforge.forge.graphView` on `auto`, the default, the graph is drawn up to 25 objects and listed in a table past that, or on a panel narrower than 560 pixels
- [What the target runs as the clone writes](forge-reference.md#what-the-target-runs-as-the-clone-writes): the **Automation** row, and what Review reads of the target's metadata
- [Emails and phone numbers](forge-reference.md#emails-and-phone-numbers), neutralized unless you keep them, and [whether the emails go out](forge-reference.md#whether-the-emails-go-out)
- [Before the run writes](forge-reference.md#before-the-run-writes): the target, what fires, what the run is about to read and to write
- [Copy the files of the cloned records](forge-reference.md#copy-the-files-of-the-cloned-records)
- [Gaps and their decisions](forge-reference.md#gaps-and-their-decisions), and [Review's controls](forge-reference.md#reviews-controls), with [Checkpoint first](forge-reference.md#checkpoint-first)
- [Templates](forge-reference.md#templates), kept in the workspace's `.sandforge/forge-templates.json`
- [Verify what a run wrote](forge-reference.md#verify-what-a-run-wrote), and [resume a run that stopped](forge-reference.md#resume-a-run-that-stopped)
- [The run's audit entry](forge-reference.md#the-runs-audit-entry)

## From the command line

When you're scripting (CI, batch sandbox refresh), skip the wizard.

Forge's command line is two TypeScript scripts in this repository, `sandforge-clone.ts` and `sandforge-cleanup.ts`. The `sandforge` npm package runs them with Node.js 20.19 or later and no checkout: `npx sandforge clone --help`, `npx sandforge cleanup --help`, and each command below with `npx sandforge clone` or `npx sandforge cleanup` in place of `pnpm exec tsx packages/extension/cli/sandforge-clone.ts` or `sandforge-cleanup.ts`. From a checkout, run them from its root, after installing its dependencies and building the shared package they import:

```bash
git clone https://github.com/StephaneBerthoz/sandforge.git
cd sandforge
pnpm install
pnpm build:shared
```

Then, from that directory:

```bash
# Authenticate the orgs, one-time (a production or Developer Edition org: without --instance-url)
sf org login web --alias MY-PARTIAL-COPY --instance-url https://test.salesforce.com
sf org login web --alias MY-DEV --instance-url https://test.salesforce.com

# Clone a record graph (dry-run first, real second)
pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
  --record 500XX00000000001AAA \
  --source MY-PARTIAL-COPY \
  --target MY-DEV \
  --depth custom --custom-depth 5 \
  --max 50 \
  --anonymize \
  --dry-run

# When happy, drop --dry-run, and keep the JSON summary of the run
pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
  --record 500XX00000000001AAA \
  --source MY-PARTIAL-COPY \
  --target MY-DEV \
  --depth custom --custom-depth 5 \
  --max 50 \
  --json > clone-summary.json

# Undo that run: delete what it created, and nothing else
pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
  --remove clone-summary.json --target MY-DEV

# No summary kept? Clean up instead: preview first, it only prints counts
pnpm exec tsx packages/extension/cli/sandforge-cleanup.ts \
  --target MY-DEV \
  --since today \
  --dry-run

# Then delete, limited to the objects the clone wrote
pnpm exec tsx packages/extension/cli/sandforge-cleanup.ts \
  --target MY-DEV --since today \
  --objects Case,Contact,Account
```

The clone's summary, its dry run's too, names each field the target took none of the values of, and why: not in the target, hidden from the user the run writes as by field-level security, or read only (`result.fieldsNotWritten` with `--json`). The cleanup does not know what the clone wrote: it selects every record your user created on the target in the `--since` window, including records you made by hand. Read the counts from the preview, and name only the cloned objects in `--objects` before you drop `--dry-run`. A run made in the wizard can instead have exactly its own records deleted from **History** ([above](#delete-what-a-run-created)), and a run of the clone whose `--json` summary you kept can have them deleted with `--remove` ([reference](forge-reference.md#the-command-line)).

`--query "SELECT Id FROM Account WHERE Industry = 'Energy' LIMIT 50"`, in place of `--record`, clones each record a query chooses with what it reaches, a record they share written once, and `--roots-plan <file>` keeps those its dry run chose for the run to write. `--object <ApiName>`, repeated, clones whole tables in place of a record, each `--where <condition>` filtering the `--object` before it. A lookup at a table it does not write keeps the ids the target holds, and goes empty, said, for those it does not ([how](forge-reference.md#the-command-line)): From a production source, a clone anonymizes the personal fields it finds unless `--no-anonymize` is given, at every depth, and says before it reads a row why, and how many it leaves ([reference](forge-reference.md#the-command-line)).

```bash
pnpm exec tsx packages/extension/cli/sandforge-clone.ts \
  --object Account --where "Industry = 'Energy'" \
  --object Contact --where "Account.Industry = 'Energy'" \
  --source MY-PARTIAL-COPY --target MY-DEV \
  --depth direct --max-total 20000 --dry-run
```

A run that writes stops before it does, exit `1`, unless you accept what the target would do: `--accept-automation` when it runs automation as the clone writes, `--accept-emails` when it delivers the emails of what still runs, or would not say whether it does. The first never stands for the second. `--mute-automation` keeps quiet what the target's own bypasses keep quiet, and `--checkpoint-first` takes a checkpoint of what the run writes. Every flag, what the command prints before it writes, its journal, `--resume`, `--verify`, `--audit` and its exit codes are in [the reference](forge-reference.md#the-command-line). The other scripts are in [Command line & CI](../ci-examples/README.md).

## Common errors and what they mean

| Error                                                                                                              | What it means                                                                                                                                                                                                                                                                                                                                                                  | What to do                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DUPLICATE_VALUE` <a name="error-duplicate-value"></a>                                                             | A record with this External Id already exists on target.                                                                                                                                                                                                                                                                                                                       | Re-run from the command line with `--upsert`, or run `sandforge cleanup` first.                                                                                                                                                                                                                                                                                                                                                                                   |
| `INVALID_CROSS_REFERENCE_KEY` <a name="error-invalid-cross-reference-key"></a>                                     | A lookup points at a record the target does not have, often a user such as the owner. With `Cannot select a person account`, nothing is missing: the account a contact names is a person account, whose contact Salesforce writes itself. With `You can't associate a private contact with an account`, neither: the contact a relation names has no account in the target.    | Auto-handled for the owner: Salesforce assigns the running user. For another lookup, create or map that record in the target, or leave the lookup empty and set it after the clone. For a person account, leave the person's own contact out and change the account; point another person to a business account. For a relation of a contact without an account, give that contact its account first, adding the account to the clone, or leave the relation out. |
| `REQUIRED_FIELD_MISSING` <a name="error-required-field-missing"></a>                                               | A required FK pointed outside the scope.                                                                                                                                                                                                                                                                                                                                       | A record clone reads such a parent itself; otherwise enable "Auto-fetch parents" toggle in the wizard.                                                                                                                                                                                                                                                                                                                                                            |
| `INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST` <a name="error-invalid-or-null-for-restricted-picklist"></a>             | Value not on target, or not allowed by its record type. With `invalid currency code`, a currency the target does not hold active.                                                                                                                                                                                                                                              | Auto-handled: replaced by its record type's default, or left out, and named; refused all the same, the record goes again without it. A record in a currency the target lacks goes in one it holds, its amounts converted; to keep its own, activate it there: **Setup > Company Settings > Manage Currencies**.                                                                                                                                                   |
| `FIELD_CUSTOM_VALIDATION_EXCEPTION` <a name="error-field-custom-validation-exception"></a>                         | A validation rule of the target refused the record.                                                                                                                                                                                                                                                                                                                            | Auto-handled when the rule names a field: the record goes again without it.                                                                                                                                                                                                                                                                                                                                                                                       |
| `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY` <a name="error-cannot-insert-update-activate-entity"></a>                   | A trigger, Flow or process of the target failed on it. One whose message says `first error: UNABLE_TO_LOCK_ROW` met a lock on a record it wrote: the clone sent the row again, as for [`UNABLE_TO_LOCK_ROW`](#error-unable-to-lock-row).                                                                                                                                       | Fix or turn off that automation in the target, then retry; a read-only object (audit/history) is skipped pre-flight. When the message names the lock, do as for `UNABLE_TO_LOCK_ROW`.                                                                                                                                                                                                                                                                             |
| `FIELD_INTEGRITY_EXCEPTION` (Asset) <a name="error-field-integrity-exception"></a>                                 | Asset needs at least an Account or Contact.                                                                                                                                                                                                                                                                                                                                    | Enable "Auto-fetch parents" toggle.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `FIELD_FILTER_VALIDATION_EXCEPTION` <a name="error-field-filter-validation-exception"></a>                         | A lookup filter of the target refuses the record the lookup points at: that record does not meet its criteria there, or the filter checks the running user.                                                                                                                                                                                                                    | Make the filter optional, or deactivate it while you clone, or give that record the values the filter asks for; then retry the failed objects.                                                                                                                                                                                                                                                                                                                    |
| `DUPLICATES_DETECTED` <a name="error-duplicates-detected"></a>                                                     | A duplicate rule of the target set to Block refused the record. The clone saves past every rule set to Allow, and links a row to the record it duplicates when the rule names just one.                                                                                                                                                                                        | Deactivate that rule while you clone, or set its action on create to Allow; then retry the failed objects.                                                                                                                                                                                                                                                                                                                                                        |
| `INACTIVE_OWNER_OR_USER` <a name="error-inactive-owner-or-user"></a>                                               | The record would be owned by, or assigned to, a user inactive in the target. A clone of tables gives the running user a record whose owner is inactive there; else an assignment rule, a Flow or an audit field names that user. An `--owner-map` to one is refused first (`OWNER_MAP_INACTIVE`), unless the user the clone writes as has Update Records with Inactive Owners. | Point the rule or Flow at an active user or a queue, or reactivate the user, or map the owner to an active one; then retry the failed objects.                                                                                                                                                                                                                                                                                                                    |
| `ENTITY_IS_DELETED` <a name="error-entity-is-deleted"></a>                                                         | The record, or one it points at, was deleted in the target: written by an earlier run and linked to by a retry of it, or deleted while the run went on.                                                                                                                                                                                                                        | Restore it from the target's Recycle Bin and retry the failed objects, or run the clone again from Review rather than as a retry.                                                                                                                                                                                                                                                                                                                                 |
| `UNABLE_TO_LOCK_ROW` <a name="error-unable-to-lock-row"></a>                                                       | Another operation held the record, or the record it hangs from: a job, an integration, the target's own automation. Usually transient. A trigger whose update met the lock refuses under its own code: `CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY … first error: UNABLE_TO_LOCK_ROW`.                                                                                               | Retry the failed objects. If it keeps coming back, wait for the target's jobs and integrations on those records to finish, then retry.                                                                                                                                                                                                                                                                                                                            |
| `REQUEST_LIMIT_EXCEEDED` <a name="error-request-limit-exceeded"></a>                                               | The org has used its API requests for the last 24 hours, or runs too many long requests at once: every request is refused until some free up.                                                                                                                                                                                                                                  | Wait until requests free up (the Monitor page shows the usage), then retry. A write sends up to 200 records a request; a lower depth or fewer records per object takes fewer.                                                                                                                                                                                                                                                                                     |
| `INVALID_SESSION_ID` <a name="error-invalid-session-id"></a>                                                       | The session SandForge holds for the org expired, or was ended by a logout, a password change or an administrator: Salesforce refuses every request made with it.                                                                                                                                                                                                               | Authenticate the org again: **Connect Org**, or `sf org login web --alias <alias>`, with `--instance-url https://test.salesforce.com` added for a sandbox or a scratch org; then retry the failed objects, or run the clone again from Review.                                                                                                                                                                                                                    |
| `INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY` <a name="error-insufficient-access-on-cross-reference-entity"></a> | The record names, in a lookup, a record the target does not have, or one the running user cannot read, or edit when it is the master of a master-detail: a record it neither owns nor is shared, such as one the target already held, which the clone linked to.                                                                                                               | Look for that record in the target. If it is not there, include its object in the clone. If it is, share it with the running user, give it View All or Modify All on the object, or connect the target with a user who has that access. Then retry the failed objects.                                                                                                                                                                                            |
| `NUMBER_OUTSIDE_VALID_RANGE` <a name="error-number-outside-valid-range"></a>                                       | A number has more digits before the decimal point than the target's field allows.                                                                                                                                                                                                                                                                                              | Give the field the same length and decimal places in both orgs, or change the source value.                                                                                                                                                                                                                                                                                                                                                                       |
| `MALFORMED_ID` <a name="error-malformed-id"></a>                                                                   | A field the target takes as an ID got something else: a lookup on the target that is another type on the source, or a `--map` writing another field into it.                                                                                                                                                                                                                   | Give the field the same type in both orgs, or leave it out with `--exclude Object.Field`.                                                                                                                                                                                                                                                                                                                                                                         |
| `CANNOT_EXECUTE_FLOW_TRIGGER` <a name="error-cannot-execute-flow-trigger"></a>                                     | A Flow of the target, or a process, failed on save; the message names it. The org's email deliverability is not why: on System email only or No access, a Send Email action is held back without an error and the record saves. Past the emails the target has left today, a Flow that sends fails.                                                                            | Deactivate or fix that Flow, or give the running user a custom permission its start condition skips (Review's **Automation** row names them); then retry the failed objects. Past the day's emails, a bypass that keeps the Flow quiet, or a smaller run, avoids it.                                                                                                                                                                                              |

The wizard's Errors and Notes panels show an explanation and an action hint under each message they recognize, in the SandForge interface language: English, French, German, Spanish, Japanese or Brazilian Portuguese, and so do the execution screen and the results under the error that stopped a run. A hint whose code has a row above links to that row. Each message the target gave ends with the fields its error named, in brackets, where the message does not already list them: a restricted picklist's refusal names the value it refused and not the field.

What the run answers itself, writing a record again without the fields a refusal names or sending again a call the target never got, is in [the reference](forge-reference.md#refusals-the-run-answers-itself).

## What's next?

- [Forge: Reference](./forge-reference.md)
- [Forge: Record-Scoped Clone (architecture)](./forge-record-scoped.md)
- Sample scenarios: see `packages/extension/examples/`
