# Sync

Synchronize data between two Salesforce orgs with field mapping, transforms, and conflict resolution.

<!-- how-to:start: written by scripts/sync-module-howto.mjs from howTo.sync in packages/webview/src/i18n/locales/en.json -->

## How to

1. On the Sync tab, pick the Source and Target orgs and add the objects, each with its operation.
2. Set the Options if needed, then on Fields map or transform a field only where the orgs differ.
3. On Review, check what each object does; Save as a Sync configuration keeps it under Saved.
4. On Simulate & run, Simulate says what it would write, then Run the sync writes it.

**Tip:** Start Quick Sync copies whole objects in three screens, every record inserted; its Estimate counts them first.

<!-- how-to:end -->

## Quick Start

1. Navigate to **Sync** from the sidebar (requires at least 2 connected orgs)
2. Select a source org and a target org
3. Configure the object set -- pick which objects to sync and set batch sizes; once an object is written by upsert or update, choose what a run does when the target already holds the record; then, under **Options**, a delta run, the emails and phone numbers and the files
4. On **Fields** (optional), map fields between source and target if their names differ, and add a transform rule to a field (with no mapping, fields with the same API name are copied, and with one, every field it does not name still is)
5. Check on **Review** what each object does, then on **Simulate & run** simulate the run to see what it would write, and run it. Tick **Checkpoint first** to be able to rewind it as well as remove it. **New sync** and **See in History** end the results

## Features

### Org Selection and Configuration

- **Source and Target Orgs** -- Select from your connected orgs with OrgBadge indicators
- **One write direction** -- Records always flow source to target, and the
  page asks for no direction. To copy the other way, swap the source and
  target orgs: a configuration asking for _target to source_ is refused before
  it runs. A saved configuration's _bidirectional_ reverses nothing either: it
  adds a pass that reads the matching target records first and applies the
  strategy below before the write, which still goes to the target.
- **Full or delta** -- A full run reads every object whole, as its filter allows, up to `sandforge.sync.maxRecordsPerObject` records of each (50,000 by default and at most: a run holds every record it reads of an object), whatever the org -- a production org or a Developer Edition is read as a sandbox is, and Review says the bound. An object with more is read up to it: a notice, and the command line's summary, say so with how to read the rest -- a filter on `CreatedDate`, one range per run -- or to copy a sample of the source that fits the target with Forge's Depth ALL; on the command line `--max-records-per-object <n>` sets the bound, and `--fail-on-partial` exits `3` on such a run. A delta run of a saved configuration reads each object from the watermark its last good run recorded: the source's latest `SystemModstamp`, read from the org before that run read the object, and kept with the org's time it was read at. The next read starts at the earlier of the watermark and five minutes before that time, for saves committed during a read: a source nothing changed in since reads nothing again, however long after its last change. A watermark recorded before 1.88.0, without that time, reads from five minutes before it. The results, and the command line's `delta:` line -- a dry run's included --, say the point the read started from, and the watermark when that point is earlier (`delta.readFrom` beside `delta.since` in `--json`). The first run, a run after the object's filter, fields, key, mapping or the run's strategy changed or its files were turned on or off, a run after the anonymization was turned on or off or keyed by another salt -- the records a delta read would pass over keep in the target what an earlier run wrote, the personal data as the source held it when it did not anonymize --, and a run after **Run full next time** (Saved tab) read the object whole, and the results say why. So does, once, the first run of an object with field mappings since 1.71.0, whose runs before wrote its mapped fields alone: the records it would not read again get the other fields. An object that failed, was cancelled, had a record or a deletion refused, or was read up to a bound keeps its previous watermark; so does one whose records the run left without a lookup it was to set once the record it names was written -- one of the same object, or of one written after it in a cycle -- the update refused or never sent, and the results say how many, so that the next run reads them again and sets it. An object of a cycle records its watermark once those lookups are set, never before. What the overlap reads twice is written twice, so a delta configuration writes every object by upsert on an External ID or by update. With **Delete in the target what the source deleted** (off unless ticked) a delta run also reads the source's recycle bin and deletes the one target record each deleted record is tied to by that key -- never one it cannot tie to exactly one deleted record, or whose key a source record still holds; Production Guard judges such a run as a delete, which it refuses on a production-tier org. The run keeps the ids of what it deleted, and its removal brings them back from the target's recycle bin while they are there. A configuration asking for incremental or CDC is refused before it runs, and no metadata is deployed
- **Saved and Real-Time tabs** -- Besides Sync and History, the page offers Saved, which lists the saved configurations, then the schedules that run them (see [Saved configurations](#saved-configurations)), and Real-Time, which follows the change events (Change Data Capture) the source org publishes and writes each change to the target as it comes, and lists under **Conflicts**, below, the real-time changes held for a decision; the tab counts them. See [Real-Time](#real-time)
- **When the target already holds the record** -- asked on the first step once an object is written by upsert or update, the writes that find a record the target holds (by its key, by its id), with four answers, all of which act. Source wins, the default, overwrites it with the source's values and reads nothing of the target first; target wins keeps the target's values; newest wins keeps whichever of the two was changed last (the target record only when both sides carry a readable `LastModifiedDate` and the target's is later; the source whenever either side has no readable `LastModifiedDate`, or the two are equal); merge takes the source's values and keeps the target's where the source has none (a field-level merge that starts from the target record and takes the source value of every conflicting field that has one). Any answer but the first is sent as a bidirectional run with that strategy: the pass that reads the matching target records before writing, for the objects written by upsert or update -- an insert creates a record whatever the target holds, and nothing of it is settled. Review and the history say the answer in the same words. Manual review is not offered for a run: no run shows its conflicts to anyone before it writes, so a configuration asking for it is refused before it runs, with the four it can pick from. A wizard draft saved when it was still offered reopens on target wins -- keep the target's values, which writes no source value over a different target value -- and the page says so until another answer is picked. Conflicts, on the Real-Time tab, lists only real-time changes

### What a run writes

- **Emails and phone numbers neutralized** -- unless the configuration says otherwise, every email address a run writes goes in under `.invalid` -- or under `.test`, reserved as well, when the target refuses `.invalid` -- and every phone number as a fictional one, as Forge writes them, so that what the target's flows and automation send to them reaches no one -- what they send to those records' owners, the records the target already holds and an address an alert names may still go, and the run's question says so before it writes ([Execution and Results](#execution-and-results)); the results, Quick Sync's included, the history entry and the command line say once for the run how many it neutralized and in which fields, as Forge's results say it, in the panel's language and apart from every refusal -- or that it wrote them as the source holds them, as it was asked. The field a write matches on (its external id), or each field of the key of an object matched on fields, is kept as read, so an upsert still finds the copy an earlier run wrote. Untick **Neutralize emails and phone numbers** under **Options** on the Select Orgs & Objects step to copy them as the source holds them (`keepContactPoints` in a saved configuration, `--keep-contact-points` on the command line)
- **Personal data anonymized** -- in the mode `everything` of `sandforge.anonymization.mode` ([Anonymize everything by default](../faq.md#anonymize-everything-by-default)), or when the configuration says `anonymize: true`, every personal field of the rows is anonymized before it is written. **Anonymize every personal field**, under **Options** on the Select Orgs & Objects step, is ticked by default in that mode; unticked there, or ticked in another, the configuration keeps the choice (`anonymize: false` or `true`) wherever it runs, and says nothing otherwise, following the mode. The fields are those a Forge clone anonymizes in that mode -- the names of people and companies, every part of an address, the birthdates, the long texts, the emails and phone numbers and what the personal data detector names -- and those the source org classifies in Setup, carried to the target field their mapping writes, read on the target's describe of each object. Each value becomes a pseudonym drawn with the generators of the [Frozen Dataset](frozen-dataset.md), keyed by the salt it keeps: VS Code's secret storage in the editor, made by the first run that asks for one; `SANDFORGE_FROZEN_SALT` or `--salt-file` on the command line. The same value gets the same pseudonym on every object and every run: a lead and a contact that share an email share its pseudonym, a record a later run writes again keeps its pseudonyms, and a bidirectional run, which compares the source's rows anonymized with the target's, finds no conflict where nothing changed. That saves no write: a full run writes every record it reads, and a delta run reads what changed since its watermark. A delta configuration that starts anonymizing, or whose salt changes, reads each object whole once, so that the records earlier runs copied as held, or under another salt, are written again anonymized; so does, once, the first anonymizing run of one whose watermarks were recorded before 1.88.0, which did not keep what they were anonymized with, and of one recorded before 1.89.0, whose runs copied the short texts as read. An object no row of which reached the anonymization -- a delta read that found nothing changed, an insert whose records earlier runs all copied -- is said as such ("No row of Contact to write"), never as an object without personal data: none of its fields was looked at. The files of the records are not anonymized: a run that anonymizes and copies files is refused, nothing read or written, until the files are accepted as they are (see [Files](#files)). An email goes under `example.invalid` and a phone number in the range kept for fiction, which the neutralization above leaves as they are; a postal code keeps its first two characters, coordinates are rounded to one decimal, a street, a city, a state, a country and a birthdate are emptied, and a long text is redacted where it stands, the values the record's other fields held replaced by their pseudonyms; any other text the detector or the classification names has each digit and letter redrawn, its shape kept. Each text field of one line no rule names is read too for the personal data it holds, and only what proves what it is is replaced where it stands -- an address, an IBAN, a card or a social security number whose check holds, a number after its country code, the row's name, email or phone --, any other code or number staying as read ([Short texts, in a copy](dataops.md#masking)): never a field the write matches on or may match on, one the target holds unique or a constant mapping writes; the name of someone the record does not hold stays as written, the command line says how many such fields it read, and **Verify** leaves them out of its comparison with the source, as it does the fields anonymized. The field the write matches on is written as read, and so is each field of an object matched on fields -- an upsert by an email held as an External ID would otherwise write a second copy; Review says it before the run, and the results name the key's fields that hold personal data -- and so are the values a constant mapping or an add-on writes, the configuration's own; the transforms apply to the pseudonyms. A personal field the target holds unique, which the detector names only by a word of its API name, a name in another language than English or a French social security number, is written as read too, as a write may match on it: the command line names it before and after the run, and `--json` under `keysAsRead`. A run with no salt kept where it runs -- a command line given neither -- draws one for itself and says so: its pseudonyms are its own, and the next run gives the same values other pseudonyms. The salt is never written in a configuration, saved, exported or in a pipeline: for a teammate's runs to give the same pseudonyms, hand them the salt with **SandForge: Copy Frozen Dataset Salt**. A schedule and a Quick Sync follow the setting, Quick Sync saying it before it runs; a pipeline's run goes `standard`, as `sandforge pipeline` does, unless its configuration says `anonymize`. Real-time replication does not anonymize. The simulation, the results, Quick Sync's included, the history entry and the command line name the fields anonymized by object, the values replaced, the salt's fingerprint and the field a write matches on when it is personal, never a value; `--json` says `anonymized` and `anonymizedFields`, and the result's `anonymization`. Sync writes the target alone: a pseudonym never goes back to the source, and _target to source_ is refused before any run
- **The fields the target takes** -- each record goes with the fields the target lets the running user write, read from its describe once a run. An account goes with the fields of its kind, as Forge sends it: a business account without the fields only a person account holds (`FirstName`, `LastName`, `Salutation`, the `Person…` fields, the `__pc` fields), a person account without the `Name` the platform computes, and a person account the target takes as a business one -- it has no person accounts, or the record type it gets there is a business account's -- with its name and without the person fields. One sent without its record type goes in as a person account where the target's describe names Master for the user the run writes as and a person account's type is the only one open to that user
- **Encrypted fields read masked** -- a classic encrypted field (`encryptedstring`) that the user SandForge reads the source as sees masked, lacking View Encrypted Data, is left out of every record a run writes -- and, on a bidirectional run, out of the comparison -- rather than copied as its mask (`***-**-1234`) over the target's value; Review warns of it per object, and the results, the simulation, the history entry and the command line name it
- **Record types** -- a record's `RecordTypeId` is mapped to the target's record type of the same object and API name, from both orgs' active record types, read once a run before the first object whose records carry one. A record whose type has no active counterpart in the target, or one the running user may not use there, is held back with the reason (`RECORD_TYPE_UNMAPPED`, `RECORD_TYPE_UNAVAILABLE`), as Forge holds them back: written without it, it would take the type the target gives, a business account's for a person account
- **The record type the target gave** -- a record on Master in the source, or of an object whose `RecordTypeId` the run does not write, goes in without one, and the target gives it its type: the default of the user the run writes as or, where that user's describe names Master, the one other type open to them when there is exactly one, and Master when there are none or several. The simulation predicts it, object by object, from that user's describe. Once the last record is written and the mute's permission sets given back, the run reads back the first 200 of each such object, a request an object counted among its API requests; the results, the history entry and the command line say how many records went in so, why, and what they hold. Where they hold another type than predicted, an automation of the target set it, and what still ran of a muted run is named; a read-back that failed is said in the org's words. `--json` carries `recordTypeGiven` on each object
- **Parents first** -- a run writes its objects in an order read from the target's describe of each: every object a lookup of another names -- the lookups its write carries: every lookup but one a mapping takes to another field or the configuration excludes, and those its mappings and add-ons set -- before that other, and the configuration's order wherever no lookup decides. A case added before the contact it names is written after it, and its `ContactId` names the contact's copy. Objects whose lookups name each other -- an account's primary contact, the contacts' account -- keep the configuration's order among themselves: the records of the one written first go in without their lookups at the ones written after it, and once the last of them is written an update gives each record the copy its lookup names, as Forge's second pass does. A lookup the target requires goes in with the first write, as before, and so does any lookup of an update. A lookup at a record the run did not write goes in the update as the source holds it, as the first write sent it before: between two sandboxes of one production the target holds that record under the same id. The results say per object how many records were given their lookups so, and how many stayed without one, with why -- the record it names refused in this run, the update refused (with the target's words), or the run stopped first -- each on a line of its own beside the object's other lines, not among its refusals. The page's run, a re-run, a saved, scheduled or pipeline run, a Quick Sync, a simulation and the command line all write in this order; Review lists it, and the simulation says it
- **Records an earlier run copied** -- an insert of a saved configuration leaves as they are the records an earlier run of it copied whose copy is still in the target, found before the first write by the configuration's record of which copy each source record became, and the target asked by those ids: each run of it inserts only what the earlier ones did not copy. A copy deleted from the target since is inserted again. The results, the history and the simulation say per object how many it left so, counted as skipped, and apart, as linked rather than copied, those an earlier run linked to a record the target already held. A run whose configuration's record cannot be read, with an object it inserts, is refused before it writes, since it would insert a second copy. Each call of a write keeps the pairs of the records it wrote as it answers, before the next goes: a run killed part way keeps those of every call answered before. A run that inserts an object an earlier run of the configuration into the same org left part way -- stopped during a call, whose records the target gave no id of; while a Bulk API job ran that no line of its file answers; or holding records it created whose source record no pair names, as a run killed before its pairs were written, or by a version before 1.90.0, does -- is refused before it writes, its dry run too, under `SYNC_EARLIER_RUN_OPEN`, naming that run's file, the object and the rows: those records would be copied a second time. A record of the earlier run whose source record a later run copied again is not one of them, nor one a run deleted since that no removal brought back, nor a run of the configuration from another source. A row that waits for a lookup at a row of the same write, or at an object a cycle writes after it, is paired once the pass that sets that lookup has run, or as the run stops or fails short of that pass, its results then saying the lookup was not set: a run killed before then holds it among those records. A run of the configuration after one that stopped or failed so leaves the record as it is, the lookup unset. A record named by no `copies` line, as in a file written before 1.87.0, is taken as paired when a pair names it. The way out is that run's removal: on the command line `sandforge sync --remove <its file> --target <alias> --sweep-list`, then `--sweep`, which settles the call once nothing of it is left in its window, or the removal alone for records no pair names; on the page, its removal under **Runs that never ended** on the History tab, with **Sweep first**, the message naming the run's file. A run another window or command line is still writing is not one of them. An upsert finds its record by its key, an object matched on fields by the fields of its key (below), and an update or a delete by the source record's id; a Quick Sync, which keeps no configuration, and a run of one that is not saved insert every record they read, and Quick Sync's estimate and a history entry's **Run again** say first how many the last run between the same two orgs created that are still in the target
- **Records matched on fields** -- between two orgs that share no ids (two scratch orgs, two Developer Editions, sandboxes of two productions) and a target with no External ID to match on, an update or an upsert can find the target's records by one to three of its fields instead: on the Select Orgs & Objects step, set the row's **Match by** to **Match on fields** and name them, comma-separated (`matchKey` in a saved configuration, `--match <Object>=<Field>[,<Field>]` on the command line, with the object given by `--object`). Before it writes the object, the run reads the target by the key's values as it writes them -- mapped, transformed, its lookups pointed at their copies, its prices settled, so a price matched on `Product2Id, Pricebook2Id, CurrencyIsoCode` compares the target's ids -- two hundred values a statement, every page read; text compares in any case, as the org compares it, a lookup by its record id, a number, a checkbox and a date by value. A record found once is updated, by its id in the target and without the fields the user may set only as a record is created; one found by none is created by an upsert and refused by an update (`MATCH_KEY_NOT_FOUND`); one whose key two target records hold (`MATCH_KEY_AMBIGUOUS`), another row of the write holds too (`MATCH_KEY_REPEATED`) or that has a key field empty as written (`MATCH_KEY_EMPTY`) is refused, never written, and what hangs from it is held back as under a refused parent. A record found counts as updated, never created: the configuration keeps it as a record the target held, the run's file names it among the copies, which **Verify the run** compares it through, its earlier values are kept before it is written over, and a removal gives them back and deletes only what the run created. A key field must be one the run writes: filterable in the target, not a formula, and a text, a picklist, an email, a phone, a URL, a lookup, a whole number, a date or a checkbox; any other -- a text area, an encrypted field, a multi-select picklist, a date and time, a number with decimals -- refuses the object before any read, naming the field, and a read the org refuses (an unindexed field of a large object) refuses the object with its words and the hint to match on an External ID; the objects written before it stay as written. A key is refused with an External ID field (one or the other), on an insert or a delete, with `Id`, past three fields, on a field an add-on, a constant or a formula writes, and on a run that keeps the target's values where the two orgs differ, which reads the target by an External ID or the id. The simulation reads the key the same way, in place of its lookup of the key a write is told by, so it counts what the run does; the results, the history, the simulation and the command line say per object the fields, how many records were found and not found, those refused for their key by why, and the key's fields written as read, never a value (`matchKey` under each object with `--json`), and the audit entry names the fields. A change of key reads a delta configuration's object whole once; deletions are not carried for an object matched on fields. Not yet: matching on a parent's field (`Product2.ProductCode`), a lookup at a record outside the run resolved by its object's key, owners by username, Quick Sync and Real-time
- **Lookups at records the run wrote** -- a lookup at a record an earlier object of the run wrote names its copy in the target. A record whose lookup names a record the run set out to create -- an insert, or an upsert -- and the target refused, or the run held back, is held back too, counted and said once per lookup ("`PARENT_REFUSED`: 1 260 Contact records held back, not sent: the Account record their AccountId names was refused in this run"), never written without its parent; its own children are held back in turn. So is a record whose lookup names a record of an object the run leaves out, as it asked before its first write, the target taking none of that object's records: the object is read all the same, as a simulation reads it, and nothing of it is written. Its gate, and a simulation's, read those records before the first write, with the records of the objects whose lookups name them, and count the rows they hold back apart from the records to write (`heldBack` under `writeCheck`), as its refusal names them. A record an update did not reach is the target's already, and its children name it as they did. Held-back records count as failed, and removing the run has nothing of them to remove
- **Lookups within one object** -- a lookup at another record of the same write -- an account's `ParentId`, any lookup of an object at itself -- is left out of the write that creates both and set by a second write once the record it names has its copy, as Forge's second pass sets it; two records that name each other are each given the other's copy. A record whose record there was held back is held back with it; one whose record the target refused stays without the lookup, and the results say how many, as they say an update the target refused, on a line of their own, not among the refusals
- **Lookups at records earlier runs wrote** -- a saved configuration keeps which record of the target each source record its runs inserted, upserted or linked became, between the same two orgs, and a later run -- a delta run, or any other -- points a lookup at that copy: contacts synced after their accounts, by another run, go under the accounts' copies rather than with the source's ids. A record the run refuses is not taken for refused while an earlier run's copy of it is in the target. Kept on disk beside the runs' creations, one file per configuration (200 000 records at most, the oldest going first), never in the settings VS Code saves whole; removing a run forgets the records it took, a delta run forgets the records it deleted as the source had deleted theirs -- neither a later object of the run nor a later run points a lookup at them -- and deleting the configuration forgets them all
- **Linked to an existing record** -- a record the target refuses as a duplicate of one it holds, naming it -- a value of a field it keeps unique (`DUPLICATE_VALUE`), a duplicate rule that matched one record -- is linked to that record, as Forge links it: what hangs from it goes under the target's record rather than being held back. Counted as skipped, not failed, and said once on a line of its own beside the object's other lines, with the target's words, not among its refusals ("3 records linked to records the target org already holds, not written"); the run did not create it, so removing the run leaves it
- **Currencies** -- between two orgs with several currencies, a record in a currency the target does not hold active, which it would refuse ("invalid currency code"), goes in the target's corporate currency, each of its currency fields converted into it at the source's rates -- divided by the source's rate of its currency, multiplied by the target's rate of the corporate one, rounded to the field's decimals, an opportunity's at the dated rates of its close date where an org has advanced currency management on -- as Forge and Autopilot write it. A record whose currency is its parent's, which the target takes none of its own for -- an opportunity's products -- has its amounts converted as its parent's were. Both orgs' currencies are read once a run, before the first object whose records carry one -- whether advanced currency management is on from each org's currency settings, through the Tooling API -- and a currency the target holds goes as read. The run history says it per object and currency, in the panel's language and apart from the errors ("4 rows in GBP, written in USD, the target org's corporate currency — amounts converted at the source org's rates: Amount"), the command line as "4 row(s) in GBP written in USD, the target's corporate currency, GBP not being active there: amounts converted at the source's rates (Amount)", and a simulation says the same before the run
- **Price books and prices** -- the standard price book is matched to the target's, which no copy can create, and never written, which the price books' result says on a line of its own beside them, not among their refusals; the standard prices of a write of prices go in calls of their own before the custom ones, which the platform refuses for a product with no standard price; and a price in a currency the target does not hold active is left out where the run writes the source's own price of the same product and price book in the currency it would go in, the lines that pointed at it pointed at that one's copy; the object's result says how many went so, apart from its refusals (a **Prices in another currency** box in the history). Each line goes with one of its unit and total prices, the platform taking only one
- **Written again without a field** -- a record the target refused for a lookup holding an id it does not have -- the owner, a record no object of the run wrote -- is written once more without those lookups, never without one the run settled at a record it wrote, nor its record type, nor a field of the key of an object matched on fields, which stays refused with the target's words; one refused on fields a validation rule or a restricted picklist named is written once more without them, as Forge and Frozen send it. The target names one refusal at a time, so a record goes again once for each of the two kinds, never twice for the same one, and one refused again is reported with the target's last refusal. An email or a phone the run made unreachable that a validation rule refuses goes again in another form that reaches no one before the record goes without it: the address under `.test` (`jane@acme.com.invalid` becomes `jane@acme.com.test`), once; the phone as the same fictional number in up to three other layouts (`+33 (0)6 39 98 12 34`, `+33(0)639981234`, `+33639981234`), one a try. The results, `--json` and the audit entry say, field by field, how many records went in under another form and how many without the field; a simulation names, beside a rule, the email and phone fields its formula reads, read from the formula and never evaluated. The results say which fields, for how many records, and why -- the lookups and the owner left out, and the fields a validation rule, a restricted picklist or a lookup filter refused with the target's words, each on a line of their own beside the object's other lines, in the panel's language and not among its refusals, since the records were written. Once the target has refused an owner of the source so -- a record written again without its owner alone, or a refusal naming `OwnerId` -- the objects the run writes after send their records without that owner from the start, rather than a job the target refuses whole, and their results say so once; another owner still goes. A simulation asks the target which of the ids those lookups hold it has, a statement per object and 200 ids, never a row, and says how many records the run would write without them, or would be refused, a field the target requires among them
- **What the target did after a command-line run** -- `sandforge sync`: a real run that created or wrote over a record reads, once its last write is through, its mute given back and its checkpoint settled, what the target's automation did because of it: the read `--sweep-list` of its removal makes, bounded to 70 objects and 30 requests, and the Apex jobs the user it wrote as queued in its window (`AsyncApexJob`, by type and status, never a job's message or class). It counts per object what is tied to the run's records, what came late, what that user created tied to nothing and the hand work in the window, never a record's id, name or value; a contact's direct relation with its account, which the platform writes with the contact, is never counted as made, nor is a person account's own contact, which the platform makes with the account, nor the feed post of a record's creation, which the platform writes with the record when a feed tracks its object. When nothing was made and no job queued, one line says so, with the child objects past its bound and the objects no read by creator and date covers -- file links keep neither, and go with the records they belong to (`orgReaction.undated`). Its lines follow the summary, on stderr with `--json`, where its counts are under `orgReaction`, as in the run's entry of the audit trail, which `sandforge audit` and Reports show. Jobs still queued or running are named with the `--sweep-list` line that counts later what they make. Its requests are priced at the gate as a part of their own (`observe`), on a dry run too; when only they would take the run past the requests the org has left, the run goes without the read (`notObserved: "apiBudget"`), and is never refused for it. A target that has not said who the session is by the run's end, a Ctrl-C or a read that fails is said (`notObserved`), and the exit code stays the run's. Runs of the panel, Frozen loads and the steps a pipeline runs in its own process keep no such read yet

### Files

- **Copy the files of these records** (off unless ticked) -- once an object's records are written, the latest version of each Salesforce File linked to one of them, and the legacy attachments under them, are copied and linked to the records' copies in the target: a file is published on the first of its records the run wrote and linked to the others, an attachment written under its record. A file linked only to records the run did not write -- outside the filter, or refused by the target -- is not copied, and the results say how many. Files are read and written one call each way, as Forge copies them; a file kept outside Salesforce is skipped and counted
- **Never copied twice** -- files are copied by a saved configuration only, which keeps which file it copied where (5 000 at most). Running it again, in full or in delta, copies a file again only when the source holds a newer version, which is added as a version of the copy in the target, never as a second file; a copy is linked to the records it lacks. A legacy attachment, which has no versions, whose source changed since it was copied has its copy replaced: the new one is written under the target record, then the earlier one deleted -- one the target would not delete is counted as failed and named, the record then holding both. On a target where Production Guard allows no delete -- a production org -- the earlier copy stays and the change is not copied: the run never deletes there, and its results say how many changed attachments it left as copied. The command line's run of a saved configuration replaces one by the same rule, on what the target says it is: a sandbox or a Developer Edition org. A file the target already holds under the source's own id -- two sandboxes taken from the same production -- is taken as copied; such an attachment is the target's own, and is never replaced. Run full next time keeps that record. A configuration that is not saved is refused before anything is read, and the Simulate & run step says to save it first
- **Anonymized records, files as they are** -- a file cannot be anonymized: its content and its name go as the source holds them. A run that anonymizes its records ([Personal data anonymized](#what-a-run-writes)) and copies their files is refused before anything is read, as a Forge clone is, until the files are accepted as they are: **I accept that the files are copied as they are**, under the files option once the run anonymizes -- Simulate and Run wait for it, and say why --, `files.acceptedAsIs: true` in a configuration's file, or `--files-as-is` beside `--files` on a command line that names its objects. Review says it again, and the command line's `anonymize: on` line ends with `the files of the records copied as the source holds them, content and name (accepted as they are)`. Refused, a run says `refused (FILES_NOT_ACCEPTED): ...`, and with `--json` `"refused": {"code", "message"}`; its dry run names it under `wouldBeRefused`, the code under `wouldBeRefusedCodes`, and exits `1` as the run does. Sync's other refusals of files are said so too, under a clone's code where it has one (`FILES_NOT_COPYABLE`, `FILES_UNREAD`, `FILE_STORAGE_UNREAD`), or under `SYNC_FILES_NOT_SAVED` and `SYNC_FILES_RECORD_UNREAD` for a configuration not saved or the record of its copied files unread; files past the file storage the target has left (`FILE_STORAGE_EXCEEDED`) are named by a dry run that goes on, as the refusals of the gate are. A configuration saved before 1.88.0 that copies files in the mode `everything` is refused until then, a schedule's run included
- **Delta** -- a delta run finds the files of the records changed since the watermark and, besides those, the files it copied before whose source has a version stamped after it: a new version reaches the target though its record did not change. It also finds the records of the object's filter whose files changed while nothing else of them did -- a Salesforce File linked to one since the watermark, or whose latest version was published since, and an attachment created or changed under one since -- and copies those files to the copies an earlier run made of them, found by the key the object is written on, as a deletion is: those records are not written again. One the key ties to no target record, or to more than one, keeps its new files for when it changes, or for a full read, and the results say how many. An object whose files were not all copied -- one failed, or was past the cap -- keeps its watermark, so the next run reads its records again. Its watermark keeps the newest stamp of a link, a file version or an attachment those lookups looked at, and the next run looks only past it: while the records do not change the watermark stays put, and the same files were found again, and counted unchanged, on every run
- **Caps and storage** -- the largest file copied (10 MB unless set, at most 35) and the most a run copies (100 MB unless set, at most 2 000). A larger file, and the files past what a run copies, are skipped and counted, never cut short; the next run copies the latter. Before the run writes anything, the target's file storage is read (`/limits`) and the files of every object are found and measured: a run whose files would not fit is refused, with both numbers, and nothing is written
- **Simulation** -- says, per object, how many files a run would copy, how many versions it would add and how much they take, what it would skip, and what they would take of the target's file storage
- **Results and history** -- "3 files, 1.2 MB copied, 1 skipped past the caps" for the run, and per object the files copied, the versions added, the changed attachments replaced, those unchanged, those skipped by each cap and those that failed
- **Removal** -- removing a run takes back the files it created with its records (see [Removing what a run created](#removing-what-a-run-created)): a Salesforce File's first copy and a legacy attachment the run wrote, the new copy of a replaced attachment included, never a version it added to an earlier copy. The configuration then forgets the copies removed, and its next run reads their objects whole and copies them again when they are still in its scope
- A file object -- `Attachment`, `ContentVersion`, `ContentDocument`, `Document` -- is still refused as an object of its own: files travel with the records they hang on

### Removing what a run created

- **What a run keeps** -- every run, from the page, a re-run, a schedule or a pipeline's Sync step, keeps what it creates in the target as it writes it: the records it inserted, or upserted where the target held none, as the org said for each, and the files it created. A version added to an earlier copy of a file is the copy's, and is not kept. They are kept in the extension's storage, one file per run written as each call to the target answers -- each REST batch, each Bulk API job -- never in the settings VS Code saves whole, so a run a closed window stopped stays removable. A call under way when the window closed is named under **Runs that never ended**, with its object and its rows. A Bulk API job the org had opened runs on to its end on the org's side, whether the window closed or the run failed while it polled the job: the run keeps its id, reads it back by that id once the run is listed again or its removal is asked about, and the records it created are listed and removed with the run -- of an upsert, only those the org says it created. A REST batch cut off, or a job the org never opened, may have left rows in the target that are not listed, and the run's removal does not take them. Past 4 MB the runs whose creations were all removed go first, oldest first, once the records they wrote over were given back too; past 64 MB, the oldest runs
- **What a run writes over** -- a record the target held that an update wrote, or an upsert that found it by its key, was overwritten for good, and Review said it in words alone. Before each call that writes over records -- each REST batch, each Bulk API job -- the run now reads from the target the values those records hold, of the fields the call writes, and keeps them in the DataOps backup store before the call goes: on disk, readable by you alone, as a DataOps snapshot is, listed on the DataOps **Restore** tab as a backup of the target, marked as the Sync run's and saying that removing the run puts the values back too, where it can be restored -- a record two calls of the run wrote over is written once, each field as the run first found it -- or deleted, and kept for `sandforge.backup.maxAgeDays` (no number of DataOps backups pushes it out): the run's card says until when, and once its backup is gone, says before anything is asked that those values are no longer kept and offers nothing to give back. The backup's listing says how many records it holds as the run keeps them, marked partial until the run ends, so a run cut short is listed with what it kept. Each field of a record is kept once, as it was before the run first wrote it; a record the run created itself is not kept, since its removal deletes it. A classic encrypted field is not kept either when the run's user cannot view encrypted data, which the API answers masked: the run's file names it as not kept, and the card and the removal say it is left as the run wrote it. The run's file names the records written over and the backup, never a value. A call whose values cannot be read or kept is not sent: its rows are refused with why, and the run goes on with the next call. The run's results say how many records it wrote over, and offer the removal for them
- **Remove what this run created** -- on the run's results, Quick Sync's included -- which also open the run's history entry and say that a second Quick Sync inserts the records again -- on its history entry, and, for a run a closed window stopped, under **Runs that never ended** on the History tab. Nothing is asked of the org until the confirmation opens: it names the org, typed, what goes back per object, and what goes per object -- the files first, then the objects in the reverse of the order the run wrote them, children before their parents -- into the recycle bin, and what the target runs as the run is taken back, read as it opens, as a Forge removal's confirmation reads it: the Apex triggers that run after an undelete, as it brings back what the run deleted, what fires as it gives back what the run wrote over and as it sets an activated order back to Draft, and before and after each delete, the duplicate record sets it takes with the records of a run that kept the user it wrote as, and those its deletes leave empty whoever the run wrote as, among them, read as sets it may delete when the org does not say them then -- or that nothing does, or what could not be read. What a delta run deleted as the source had comes back from the recycle bin before anything else -- one emptied from it since is counted gone for good; a lookup the org puts back as it comes, on a record the run wrote over, dates that record anew, and the removal reads that date as its own doing, not as a change since the run. First, before anything is deleted, the records the run wrote over are given back the values they held before it, of the fields it wrote: only the fields that differ are written, and a record changed since the run -- modified, by the org's clock, after the run's last write -- stays as it is unless you include the changed ones; a record put back no longer names a record the run created, which then goes. A record changed since the run wrote it is kept unless you include it, and so is one that records staying in the org depend on; what the org refuses is counted with its reasons, and so are a record gone from the target and one whose values are no longer kept (its backup deleted, or past its retention). A record refused for a field whose value from before the org no longer takes -- a picklist value deactivated since, an owner no longer active, a lookup to a record deleted since -- is given back the rest of its values, and the field, left as the run wrote it, is named. A later run of the same target that wrote the run's records again is named on the card and in the confirmation: removed first, it stamps what it gives back on the earlier run, whose removal then reads those records as unchanged since it -- but for a record someone else changed between the two runs, which the later run read as last modified after the earlier one's last write, and not by the user the runs write as: it is given back that change, and the earlier run's removal reads it as changed since, kept unless you include the changed ones. A run another window is writing is not offered a removal, and its Bulk API job is never read back while that window runs. A removal that left records is offered again, for those
- **Sweep first** (off unless ticked) -- the confirmation offers to take back too what the target's automation created during the run, as the run's user, that the run did not write: a flow that opens a task on each contact a run wrote left those tasks behind once the run was removed. It is Forge's sweep, as Seed's and Frozen's removals make it, and takes what it ties to the run: what points at a record the run created or wrote over, what such a record points at, or what hangs from those, three links at most, never a record the run only linked to. Listed in the confirmation per object, a few by name, before the org's name is typed, each object says how its records were classed: **made for the run**, created from two seconds before to a minute after the record it is tied to, those within two seconds the surest; **made on a record it wrote over**; **came late**, tied but created up to 15 minutes after, and before the removal began, or by the org's Automated Process user; **tied to nothing of the run**, what the run's user created in the window; and **changed since the run**, last modified more than two seconds after the run's last write and after its own creation, by anyone but a removal of the run: the run's user too, and so what the target's automation updated once the run had written. With no more asked it takes the first two; the confirmation's button says so ("Remove 4 records and what the sweep takes"). Two ticks take what came late, and what is tied to nothing, the second refused, in the extension's words, when another run of this machine, of any module, wrote to the target in the window, or the run's user created records in it on objects neither the run nor the target's automation reaches: hand work, likely. **What stays, and why** says the rest: what another user created, what came past those 15 minutes, what the automation changed rather than created, what left the org, what the org refuses, and what another machine or a CI wrote in the window, which a sweep does not see. A sweep is made before the run's records go, but for a record of the run that points at one by a lookup the org refuses its delete for: that one goes once the record is gone, and the result says so. It looks in the objects whose records the run created and their children, in tasks, events, feed, email messages, notes and case comments, and in the objects the target's flows on those objects and on the objects whose records it wrote over create, at what the run's user created from a second before the run's first write -- its first call to the target, an update before anything was created included, dated by this machine's clock as it went and read on the org's clock at the removal, or its first created record when that is earlier -- to a minute after its last write: the last record it created, read back from those records in the org or its recycle bin, or a later call, an update or the answer of a call included, dated and read as its first write is -- less the records the run created. A run that created nothing -- it only updated, or upserted onto records the target held -- is dated by its writes alone, and the user it wrote as is read from who last modified, in that window, the records it wrote over, before they are given their values back: on a Developer Edition, the feed items that tracking wrote as an upsert matched three accounts went with its removal. A record changed since is kept unless the removal includes the changed ones, and a sweep that keeps one ends partial, or failed when it deleted nothing. A record changed by hand before the run's last write reads as unchanged, and one made by hand as the run's user where the sweep takes the automation's reads as the automation's: the list says so for what the ticks take. A removal that kept records for records created under them during the run, likely by the target's automation, names them and offers **Take back what the target's automation made for this run, then remove again**. What a sweep found made is kept with the run, and a later removal takes it though the record that tied it is gone. Production Guard judges it as a delete, and the audit trail records it beside the removal
- **Production Guard** judges the removal as the delete it is, and a removal that only gives back what the run wrote over as the update it is. It takes the target for what a Forge or a Frozen removal takes it for: on a production org the card offers nothing and says why, with the guard's reason, while a Developer Edition -- which Sync writes to as to a sandbox -- is not taken for one, and what a run created there can be removed; without a guard nothing is deleted. The removal is listed in Live Operations, and its Cancel, or the card's, stops it between two calls to the org, or two delete jobs; what it did not reach is offered again. The audit trail records it, as `cleanup_delete` from Sync with what it deleted, what it gave back (as updated) and what the org refused -- as cancelled when it was stopped
- **What the configuration forgets** -- a delta configuration's next run reads whole each object whose copies the removal took ("Full read (a removal took back copies it had written)"), and the record of the files it copied forgets the copies deleted: a later delta run never takes a removed copy for still there, and the next full read copies again what is in its scope. Nor does a later run point a lookup at a record the removal took: it leaves the configuration's record of which copy each source record became
- **A run a rewind took back** -- a checkpoint's rewind that took back what a run wrote marks it on the History tab, **Rewound** in the table and in full in its detail: rewound on a date to the checkpoint, in part when the run wrote as the checkpoint was taken or as the rewind ran, undone once an Undo brought its records back, and the objects of its configuration the checkpoint did not hold. Its removal then counts what the rewind deleted as already gone, and keeps what the rewind gave back, dated after the run, as changed since: see [Rewound runs in the histories](checkpoint.md#rewound-runs-in-the-histories). Should an Undo of the rewind bring back what that removal found gone, the run's removal in its detail says so and offers **Remove again**: every record and file the run created, read again before it is deleted, with what fires on each delete, kept as changed since the run -- the Undo dated them anew -- unless the records changed since are included.
- **From the command line** -- `sandforge sync --remove <summary.json | run file | run id> --target <alias> [--include-changed] [--accept-automation] [--store <dir>] [--sweep | --sweep-list] [--leave-undeletable]` takes a run back from the summary it printed with `--json`, saved to a file, or from the file every run that writes keeps as it goes, as the page's runs do -- in `sync-runs/` of `SANDFORGE_JOURNAL_DIR` (`~/.sandforge` by default), named as the run begins -- with the same removal, what the run wrote over given back first from the backup store the run kept it in, `backups/` of `SANDFORGE_JOURNAL_DIR`, where `sandforge backup` keeps its snapshots. A run killed, stopped by a Ctrl-C or ended by an error printed no summary, and its file takes it back all the same: a Bulk API job it had under way is read back from the target by its id first, and its records are removed with the rest. A REST call it had under way, whose records the target never gave the ids of, is said on a line and under `inFlightCall` (`objectApiName`, `rows`, `at`) of `--json`, as Seed's removal says it: `--sweep-list` shows what the run's user created in the run's window, the call's object looked at, and once it or `--sweep` has looked through the call's window on that object and nothing of it is left there, the run's file takes a mark, the command's `--json` gives the call with `settled: true`, and no removal names the call again; what is left is counted on the line, and the call stays named. Since 1.90.0 a removal -- `--sweep` included, and one that finds nothing of the run's file to remove -- exits `3` while the call stays named, or while a Bulk API job of the run is still unanswered once read back, as it does when it leaves records of the run: a script that read `0` as a run taken back whole reads `3` until the call is settled or the job answered, and its `result.status`, as its entry in the audit trail, is `partial`. `--sweep-list` keeps its own exit codes: it only reads. The window ends a minute after the last write the run made itself, never at the answer of a Bulk API job a removal read back since. What the removal left on the run's records is kept beside the summary, or beside the run's file, for the next one; the user the run wrote as, which tells the duplicate record sets the removal takes, is read from the summary (`result.runUserId`), or, from a summary that does not say it, from the run file it names (`created.runFile`), of that run alone, and given the store of the configuration the run was of, the removal tells it what it took, as the page's does. `--sweep` sweeps first, what it ties to the run alone, as the page's confirmation does; `--sweep-late` and `--sweep-untied` are its two ticks, the second refused as the page's is, and what it keeps is listed; `--sweep-list` lists what it would take and deletes nothing. A removal that left records names what the automation likely made that kept them, and that `--sweep` takes it. The duplicate record sets the org's duplicate rules wrote for the run's records go once its deletes emptied them, before the mute `--mute-automation` holds is given back, on a `DuplicateRecordSet` line of their own, as Seed's removal takes them, the page's too; one that still names a record stays, and one the org refuses to delete leaves the removal partial (exit `3`), named on a line with the org's answer. Before it writes, it says what the target runs as it takes the run back, step by step as the page's confirmation lists it -- the Apex triggers that run after an undelete as it brings back what the run deleted, what fires as it gives back what the run wrote over and as it sets an activated order back to Draft, and before and after each delete, the duplicate record sets it takes with the records of a run that kept the user it wrote as, and those its deletes leave empty whoever the run wrote as, among them -- or that nothing does; when something fires, or could not be read, it writes nothing (exit `1`) unless given `--accept-automation`, as the clone's removal does. When the user it runs as may not delete the records of an object of the run, as the object's describe says, it names each before its first delete and stops, removing nothing (exit `1`); `--leave-undeletable` removes the rest instead, leaving those with the records they hang from. The command has no Production Guard to ask: it removes from a sandbox or a Developer Edition org, and refuses any other

- **Muting the target's automation** -- `sandforge sync --mute-automation` keeps quiet, for the run alone, what the target's own bypasses keep quiet: the gate plans it from what the target runs on the objects the run writes, counts the emails of what still runs, a dry run's too, and the permission sets are assigned once it lets the run write. They are taken back as soon as the last record is written, before the run reads back what it wrote; when some were assigned, the record types of the objects it creates records of are read again before the first write, as an assignment may open others. `--remove` takes it too. See [Muting the target's automation for a run](../faq.md#muting-the-targets-automation-for-a-run).
- **A rewind instead of a removal** -- **Checkpoint first**, below, takes a checkpoint before the run. Removing the run takes back what the run wrote, and nothing else; rewinding to before it returns the objects the checkpoint holds to how they were, whoever changed them since: see [Execution and Results](#execution-and-results).

### Verifying what a run wrote

A run's results say what the API answered, not what the target holds once its flows and triggers have run. **Verify what this run wrote**, on a run's results and on its history entry, reads the target back, once it has settled, and writes nothing to either org:

- **What is read** -- what the run created, less what a removal took, and the records of the target it wrote over -- an update, an upsert that found its record -- less those a removal gave their values back. Each record is read back, two hundred a query: there, in the recycle bin, or neither, out of your sight and never taken for deleted. The target is read after a pause, then again until two readings agree (three at most); otherwise the verdict is **Unstable**. The records come to Forge's verdict, said in Forge's words ([Verify what a run wrote](../forge-reference.md#verify-what-a-run-wrote)): the records changed since the run, which a removal keeps, and the records the run's user created in its window past the run's own are listed.
- **Lookups** -- on a sample of twenty records per object, each lookup is read against the source record the record was written from, which the run's file names for every record an insert or an upsert wrote; a record an update wrote over by its id was written from the source record of the same id. A lookup the run set to a record it mapped holds, or is named with what it points at.
- **Fields the target rewrote** -- the same sample is read in both orgs, the source's put through the run's mappings, transformations and add-ons, and compared field by field. A field the target holds otherwise is named, with how many records: rewritten after the run wrote it, by a flow, a trigger, or a value the target sets itself. No value is kept or shown, and none was kept by the run: the source is read again. Not compared: a record the target no longer holds, changed in the target since the run, or in the source since the run began, each counted apart -- a sample none of whose records could be compared says none compared, and why, and nothing of its fields; a field the run left empty, which takes the target's default value; a lookup; an email or a phone field; an amount the run wrote in another currency than it read; a field the target refused and the run wrote rows again without; a rich text; a field the run anonymized ([Personal data anonymized](#what-a-run-writes)), which holds its pseudonym, named apart -- as its history entry or its `--json` summary names them; verified from its file alone, the run's anonymized fields are not known, and read as rewritten. A rewritten field does not lower the verdict: it is the target's doing, said.
- **Contact points** -- in every record of the run, the email addresses and phone numbers of the fields it wrote that someone can be reached at: none expected, the run writing each under `.invalid` or as a fictional number, unless its configuration keeps them as the source holds them. One someone can be reached at that the run should have written unreachable, or contact points that could not all be read, makes the verification partial: the panel heads it **Partial**, with why, above what the records come to, as the command line and the audit trail say it. The field each object matched on, which the run writes as read, is not counted, nor any field of the key of an object matched on fields: the run's file and its `--json` summary name them, for a run of objects named on the command line (`--object Contact:Email_Key__c`) too, every field of `--match Contact=Email,LastName`; a run kept before they named them falls back on its configuration.
- **What it needs** -- the run's file, which every run keeps as it writes. A run that only deleted what the source had deleted wrote no record to read back: Verify is not offered under it, and the command says the run wrote no record. A run kept before files named which source record each record came from has its lookups and fields checked against the pairs its saved configuration keeps between runs, or not at all, and says so; the source org not connected, they are not checked, and the verdict is partial. A run whose configuration is neither in its history entry nor saved -- from the command line, a run of a saved configuration whose `--store` is not given -- has its fields not compared, and says why: put through no mapping, a renamed field would read as one the target rewrote. The verification, from the page or the command line, is recorded in the audit trail (`sync_verify`), counts only.
- **From the command line** -- `sandforge sync --verify <summary.json | run file | run id> --target <alias> [--source <alias>] [--store <dir>] [--keep-contact-points] [--json]` verifies a run from the summary it printed with `--json`, or from its file, as `--remove` takes them. `--store` gives a run of a saved configuration its mappings and pairs; `--keep-contact-points` says the run kept the emails and phone numbers as read, which a summary or a saved configuration that says so needs not. It exits 0 when verified, 3 when partial, 4 when unstable, 1 when an org could not be read or is not the one the run wrote to (`OTHER_ORG`), 2 on a bad command line or a summary or a file it cannot read: the exit codes of `sandforge clone --verify`.

### Object Set Editor

- Add/remove objects to the sync scope
- An operation per object: insert, update by Id, or upsert on an External ID. Delete is not offered: it deleted in the target the records holding the ids the source read, which between two sandboxes refreshed from one production are the target's own; a delta configuration carries the source's deletions instead. A row that comes with a delete, from a saved configuration or an SFDMU import, still shows it, and Review says what it does. A saved configuration opened on the Simulate & run step, by **Open** on the Saved tab or SFDMU Import's **Open in Sync**, says what each of its objects does above **Simulate** and **Run the sync**, which both wait until it is read
- Configure batch size per object
- Available objects are loaded from the source org schema, without the objects no copy writes -- the list Forge and Autopilot read: users and their access, metadata, files and the links to them, a record's history, feed or sharing rows, the platform's jobs and logs. A configuration naming one is refused before it runs. A managed package's objects, such as Vlocity's, which Forge's discovery does not walk into, are offered: a sync copies only the objects it is given
- A per-object WHERE filter may only filter: a clause carrying `LIMIT`, `OFFSET`, `ORDER BY`, `FOR UPDATE`, a subquery, a comment or a semicolon is refused, including one imported from an SFDMU `export.json`
- An upsert key (external ID) is a single field API name; an SFDMU composite key such as `Name;Parent.Name` is refused, and SFDMU Import leaves one out and says so. An empty External ID box counts as no key

### Fields

The Fields step is optional, and passes as it stands: two orgs of the same schema need neither a mapping nor a rule. It shows one object at a time -- pick it under **Fields of** when the run has more than one -- with its field mappings, then its transform rules, both naming the fields of that object as one describe of it gives them. They were two steps, Field Mapping and Transforms, each with its own picker of the same object.

#### Field Mapping

An object with no mapping has its fields with the same API name copied, and the step says so. Its editor lists the mappings with a mapping type each (Direct, Rename, Transform, Constant, Formula, Exclude, Add-On) and a remove control; pick a source and a target field to add one, or click "Auto Map" to map every field whose API name is the same in both orgs.

A mapping renames or transforms its field, and that field alone: every field it does not name is still copied under its own API name, as read. One rename does not narrow the write to the mapped fields -- an SFDMU export's `BillingCity` mapped onto `ShippingCity` writes ShippingCity with the billing city, the account's other fields as the source holds them, and no BillingCity. The value a mapping writes takes the place of the source's own field of that name. A field an Exclude mapping names is not written, nor is a field the configuration excludes (an SFDMU export's `excludedFields`), renamed or not. A run and a simulation of an object imported from an SFDMU export whose query's SELECT names its fields write those alone, with the key they match on, as SFDMU does (see [SFDMU Import](migration.md)); real-time replication through the configuration does not read the query. Field names are matched whatever their case, as Salesforce matches them. The run, the simulation, the field-type check, the write order, the deletions of a delta run and real-time replication through the configuration all read a mapping so.

#### Transforms

A transform rule changes a chosen field on its way to the target, and the
step says on the page what a rule changes:

- Each rule names one field of one object. Pick the object under **Fields of**
  (when the run has more than one), then the field and the rule, and click
  **Add rule**. The rule
  changes that field alone, in every record of that object the run writes; the
  other fields, and the other objects, are written as read
- The fields offered are the object's fields in the target that the rule can
  change: text fields for uppercase, lowercase, trim, truncate, prefix, suffix,
  replace and regex replace; date fields for Format date; number fields for
  Format number and the formula rule; any field but a checkbox for Default
  value. `Id` and the External ID the object's write matches on are neither
  offered nor changed, so a prefix or a truncate cannot send the write to a
  record that does not exist
- An empty field stays empty under every rule but Default value, the one meant
  for it, and a text rule leaves a number or a checkbox as read. Replace with
  nothing to find changes nothing. Format date reads the day in UTC, as
  Salesforce gives it
- A formula rule substitutes the field value into the token `VALUE` and
  evaluates the arithmetic; a field that is not a number, a formula without
  `VALUE`, one it cannot work out, or a division by zero leaves the value as
  read. There is no conditional rule
- A rule saved before rules named a field, in a saved configuration or a draft
  left on the page, names none, and never runs: on every field of every record
  it rewrote record types, lookups, picklists and every text alike. The step
  shows such a rule with its field to pick on its row, among the fields the
  rule can change, and **Simulate** and **Run the sync** stay off, saying why,
  until it names one
- A run of a configuration that holds one is refused before anything is read
  or written, naming each such rule and its object: from the page, a saved
  configuration opened from the Saved tab, a schedule, a pipeline's Sync step,
  SFDMU Import's **Open in Sync**, a rerun from the history, real-time
  replication through the configuration, or
  `sandforge sync --config-file`, which exits 1. It is not saved either. A saved
  configuration cannot be opened in the wizard's own steps: build it again there
  and save it, or import its
  SFDMU export.json again in SFDMU Import, which names the field of each rule
- Value mapping is not offered: it takes a table of replacements the step has
  no box for. A configuration imported from an SFDMU export.json carries each
  field's values mapping as a value mapping rule naming that field, which
  changes that field alone. Per-mapping rules exist in the configuration
  format, but no screen sets them; they run once, on the value the mapping
  writes, an empty field left empty
- A Regex replace rule whose pattern is no regular expression -- `[a-`, an
  unclosed group -- is refused before anything is read or written, naming the
  rule, its object and field and the pattern, whether it is the object's or a
  field mapping's: from the page, a saved, scheduled or pipeline run, a rerun
  from the history, real-time replication through the configuration, or
  `sandforge sync --config-file`, which exits 2. It is not saved either. Run,
  it stopped the run at that object with JavaScript's own words

### Review

Before execution, the Review step shows:

- Summary badges for a delta run and for files, and, once an object finds a record the target holds, what the run does with it
- Object count, field mapping count, and transform count
- Each object, in the order the run writes it, with what it does -- insert, upsert on its key, update or delete by the source record's Id -- and why one is written later than listed ("Written after Contact, which its ContactId names"); and, when an object inserts, whether each run inserts every record again (a configuration not saved) or leaves what an earlier run copied as it is (a saved one); when an object updates or upserts, that what it writes over is kept first and put back by removing the run
- PII warnings if sensitive fields are detected in the sync scope
- When the run anonymizes ([Personal data anonymized](#what-a-run-writes)), a line that every personal field is anonymized before it is written, the field the write matches on aside, and, when it copies files, that their content and their name go as the source holds them; unticked in the mode `everything` of `sandforge.anonymization.mode`, a line that the configuration copies the personal data as the source holds it, and the two ways that do not: ticking the box, or a DataOps masking of the target afterwards with Every personal field ([Anonymize everything by default](../faq.md#anonymize-everything-by-default)). The command line says it too, before it reads anything: `anonymize: on, every personal field`, with why -- `--anonymize-everything`, `SANDFORGE_ANONYMIZATION=everything` or the configuration's `anonymize: true` -- and the salt, or `anonymize: off` for a configuration that says `anonymize: false`.
- A **Name of the Sync configuration** field and a **Save as a Sync
  configuration** button, the field and the button SFDMU Import saves with, under
  the same rule: a new configuration under a name another saved one has
  (whatever its case) is refused, nothing stored, and the page says so. The
  field proposes the two orgs the configuration runs between, followed by
  (2), (3)… when a saved configuration already has that name; a name typed
  over it is kept. The configuration is checked as a run started by hand is,
  so one asking for _target to source_, for incremental or CDC, or for manual
  conflict review is refused and nothing is stored. While the Sync page stays
  open, saving the same configuration again updates its entry, under its own
  name or a new one no other has. Once the orgs, objects, mappings, transforms
  or strategy change, or after the page is reopened, saving creates a new
  entry, so a schedule built on the first keeps running what it was built on,
  and the name proposed moves to the next free number. The saved confirmation
  disappears as soon as the configuration on screen differs from the one saved.

### Saved configurations

- The Saved tab lists the saved configurations first, above the schedules,
  and says so while none is saved. **Open** opens one on the Simulate & run
  step of the Sync tab, as SFDMU Import's **Open in Sync** does: it is read
  back from where it is kept, the step says what each of its objects does, a
  delete among them, and **Simulate**, **Checkpoint first**, the box that mutes
  the target's automation and **Run the sync** act on it as it was saved. A run
  of it is checked as a run from the Sync tab is, Production Guard judges it
  before anything is written, and it has the same progress, Pause and Cancel,
  and the same results, saying which saved configuration it is. The wizard's
  own draft is left as it was, and comes back with the wizard's steps. **Run
  now**, which ran it at once with no simulation, no checkpoint first and no
  mute, is gone.
- **Delete** asks first, says it cannot be undone and how many schedules run
  the configuration, each of which fails from its next run on, then deletes it
  and which record of the target each record of its runs became. The sync
  history keeps its runs.
- **Run full next time**, beside a delta configuration holding watermarks,
  makes its next run read every object whole. The watermarks are kept by the
  configuration and SandForge's ids of its two orgs, which a sandbox refresh
  does not change: after a refresh of the target, it is what makes the next run
  read everything again.
- **Export…**, beside each saved configuration, writes it through the Save
  dialog as a file of your project, `<name>.sandforge-sync.json`: the
  configuration as a run checks it, its two orgs written as their roles,
  `source` and `target`, never the ids this machine gave them, and without the
  dates it was saved at or any salt; its own choice to anonymize or not is
  kept. **Copy the command line** copies the line that runs that file from a
  terminal, a dry run first, between the two orgs by their aliases:
  `npx sandforge sync --dry-run --source <alias> --target <alias> --config-file
<name>.sandforge-sync.json --store .sandforge/sync`, the store keeping its
  watermarks and the files it copied between runs, as the panel keeps them.
  When `sandforge.anonymization.mode` is `everything`, the line ends with
  `--anonymize-everything`: a configuration that follows the mode says nothing
  of it in its file, and the command line runs `standard` unless told. Without
  `SANDFORGE_FROZEN_SALT` or `--salt-file`, that run draws a salt of its own,
  and says so. Take `--dry-run` off to write. **Import…**, under the list, reads such a file,
  exported here or by a teammate, asks the two orgs it runs between on this
  machine, whatever orgs the file names, and saves it among the saved
  configurations, checked as a save is: a file that is not JSON, that holds no
  configuration, or that a run would refuse is refused, with where, and
  nothing is saved. A name another saved configuration has is numbered; a file
  whose id a saved configuration has replaces it, as the command line takes the
  file as it is: the file wins. Neither reaches an org.
- **Open SFDMU Import**, on the tab, opens the page that turns an SFDMU
  export.json into a saved configuration, listed here once saved.
- A run's results end on **New sync**, which goes back to the first step
  between the same two orgs, the objects, fields and options of the last one
  gone, and **See in History**, which opens the run's entry on the History tab.
  A simulation's results offer **New sync** alone: a simulation is recorded
  nowhere.
- The sync history says what started each run: by hand, a re-run from the
  history, a schedule, or a pipeline's Sync step (see
  [Automation](automation.md)). A pipeline's Sync run is listed as such in
  Live Operations too, and is not cut by the pipeline's time budget.

### Schedules

- A schedule runs a **saved** configuration, chosen from the ones **Save as a
  Sync configuration** stored, on the Sync page or on SFDMU Import. Each is listed
  by its name; configurations saved before names were checked may share one
  (the wizard saved each changed configuration under its pair's name), and
  those are listed with the time each was saved beside it. Until one exists, the Saved tab says so, and a schedule can be
  neither created nor edited: there is no default configuration behind one.
- Editing a schedule whose configuration has since been deleted opens with no
  configuration picked, says the previous one no longer exists, and cannot be
  saved until one is chosen. A schedule naming a configuration that was never
  saved is refused.
- The check runs every 60 seconds and fires each schedule whose cron time has
  passed, once, however long the editor was closed and however many VS Code
  windows are open: the windows of one machine share which of them makes each
  run, as they do for pipeline triggers.
- When the configuration a schedule names has since been deleted, the run is
  recorded as a failure at each of its run times, the next run time moves on, and
  -- if the schedule asks to be told about failures -- a notification says which
  configuration is missing. It is not retried every minute in silence.
- The two notification switches on a schedule raise a notification in each
  SandForge panel open at the time: with _Notify on completion_ on, one says the
  run started and another that it completed -- or, when some records failed, a
  warning that it completed with errors, with the first one, and when it was
  cancelled from Live Operations, that it was cancelled; with _Notify on
  failure_ on, one says it failed, with the first error the run reported or, when
  it reported none, a pointer to its entry in the sync history. A run that fails
  in the sync engine is reported as failed, not completed. With no panel open, the
  outcome is in the SandForge output channel and in the schedule's last result.
- The Automation page's Start tab lists the same schedules under All scheduled
  runs, by the day each next runs, with the same buttons; its **Manage Sync
  schedules** leads back here to make one. Both ask for the list again once the
  soonest run is past, so the next run and the last result follow the runs
  while the tab is open.
- A scheduled run asks nobody. Where the target delivers the emails of what
  still runs, or would not say whether it does, it is refused before it writes
  anything, and its error says to run the configuration from the Sync page,
  which asks: a schedule has no setting that stands for that answer.
- A schedule is refused when it is saved, with the reason, if SandForge cannot
  read its cron expression or if no date of the coming year matches it: the
  31st of February or April never comes, and 29 February only once in four
  years.

### Real-Time

- **What it follows** -- The tab asks the source org which objects publish
  change events: the answer is the org's own list of Change Data Capture channel
  members, and each object is shown with the channel it is listed on. Only
  those can be watched: to add another, select it in Setup → Change Data
  Capture on the source org. When the org lists none, the tab says so and
  offers nothing to start.
- **What the org refuses** -- An object the org does not publish change events
  for is refused when the session starts, and the tab shows the org's answer
  word for word -- on a sandbox with Account unselected,
  `403::User not allowed to subscribe CDC without required permissions` --
  beside the objects it did accept.
- **Watched or written** -- A ticked object's changes appear in the feed as
  they come. Tick _Auto-Sync_ for it and they are also written to the target,
  through the path a Sync run writes with: only the fields the target lets the
  running user write, a change of a record type the user cannot use not
  written and said why, a lookup the target cannot take dropped rather than
  the record. A session
  that writes asks the Production Guard first, a deletion counting as
  destructive.
- **Taken back as a run** -- A session that writes keeps what it writes as a
  Sync run does, from its first write to its stop, as the Auto-Sync box says:
  the records it creates, the values of the fields it writes over -- kept
  first in the DataOps backup store on this machine, for
  `sandforge.backup.maxAgeDays` -- and the records it deletes as the source
  deleted them. Once it has stopped, **Earlier sessions**, at the bottom of
  the tab, lists it with a run's removal card: the removal gives back what the
  session wrote over, brings back from the recycle bin what it deleted, and
  deletes what it created, a record changed since the session left as it is
  unless you include it; Production Guard refuses it on a production org. A
  session still writing, in this window or another, is not offered; one a
  closed window cut short is listed with the call it had under way, whose
  rows the target may hold and the list may lack.
- **Encrypted fields read masked** -- as a Sync run leaves them out, a classic
  encrypted field (`encryptedstring`) that the user SandForge reads the
  source as sees masked, lacking View Encrypted Data, goes in no change the
  session writes, rather than as its mask; the tab names those fields per
  object once the session starts, and again when the page opens on a session
  still running.
- **Emails and phone numbers neutralized** -- as a Sync run writes them, every
  email address a change writes goes in under `.invalid` and every phone
  number as a fictional one, the same number giving the same fictional one
  throughout the session, and the external id the change is found by kept as
  read. Untick **Neutralize emails and phone numbers** in the Auto-Sync box
  to have the objects found by their record Id or an external id written as
  the source holds them; an object found by the mapping of a saved
  configuration follows that configuration's choice (`keepContactPoints`).
- **Personal data** -- a session anonymizes nothing: each change it writes
  carries the names, addresses and texts as the source holds them. In the
  mode `everything` of `sandforge.anonymization.mode`, the Auto-Sync box says
  so before Start, once an object is written, with the way that anonymizes:
  a DataOps masking of the target with Every personal field, once the
  session has stopped ([Anonymize everything by default](../faq.md#anonymize-everything-by-default)).
- **How the target record is found** -- by an external id of the target object,
  filled from the source field of the same name; by the record Id, which only
  finds the records that existed when the two orgs were copied from the same
  production (one made since is reported as not written, with that reason); or
  by the mapping of a Sync configuration saved between the same two orgs -- its
  external id, field mappings, transforms and add-on fields. A change is always
  upserted on that key, or updated by Id, whatever operation the saved
  configuration names.
- An update of a record the target does not have yet copies the whole source
  record, not the one field that changed.
- **Deletions** -- only for an object whose _Apply deletions_ box is ticked.
  The deleted record is read back from the source's recycle bin to find its
  key; one no longer there is reported as not written, with that reason.
- **A target edited after the change** -- Before writing, the target record is
  read. When it was edited after the change was made, and not by the session,
  the change collides with that edit and the conflict strategy decides: source
  wins writes it; target wins keeps the edit, and so does newest wins, since
  the target's edit is the newer one; merge writes only what the source did not
  clear; manual holds the change under Conflicts, below the panel, to be
  decided field by field or all at once. A held change is decided while its session runs:
  stopping the session drops it, and a notification says how many were
  dropped.
- **Its own writes** -- Every write of a session announces itself to the org
  as the `SandForgeRealtime` client, and the org records that in the change it
  causes. Such a change is shown as written by the session and never applied
  again, so a session between one org and itself, or two sessions writing
  toward each other, do not echo forever.
- **Stopping and resuming** -- After each batch the session stores, per
  channel, where it got to. The next session on the same source org resumes
  right after it, so changes made while nothing was listening are replayed;
  what was received and not yet written when a session stopped is replayed
  too. The org keeps change events for three days: a resume point it no longer
  holds is replaced by every change it still holds, and the tab says so. A
  sandbox refresh forgets the stored points.
- **One session at a time** -- It runs in the extension, not in the panel:
  closing the panel does not stop it, reopening the tab finds it, Live
  Operations lists it and its Cancel stops it. A connection the org closes --
  an expired session -- is reopened from the stored points, three times at
  most, before the session stops in error with the org's answer.
- The feed says what became of each change: written, not written (with the
  target's refusal), watched only, target edit kept, held for a decision,
  deletion left alone, or the session's own write coming back. A change the org
  could not describe in full arrives without its values and is read back from
  the source; an overflow notice in its place is reported as not written, and a
  Sync run brings the target up to date.

### Simulation

- **Simulate** on the Simulate & run step reads both orgs as the run would and writes
  nothing. Each object is read with the same query, the rows the platform
  writes itself are set aside, and the mappings, transforms and add-ons are
  applied; on a bidirectional run the matching target records of an object
  written by upsert or update are read and compared as the run compares them. The target is then asked, a few hundred
  records at a time, whether it holds the key each record would be written on:
  the External ID for an upsert, the Id for an update or a delete.
- The results step shows, per object, the records the run would insert,
  update or delete, those it would skip (the rows the platform writes itself),
  those the target would refuse as asked -- an upsert record with no External
  ID value, an upsert on the Id, an update or a delete naming an Id the target
  does not hold, since the platform creates no record of an id it is given -- and,
  on a bidirectional run, those in conflict: records both orgs hold whose
  values differ on a field the run writes, with the fields and the strategy
  that decides. **Run the sync now** runs the configuration just simulated;
  change the configuration and the findings are put away, since they no
  longer say what a run would do.
- It counts as refused what the run then refuses before the target decides
  anything, from the same preparation: the records of a record type with no
  counterpart in the target or closed to the running user, and the records
  under one it counts refused. And what the target refuses on every record
  that carries it, known from its describe, as Forge's simulation finds it: a
  field the target requires left empty on a record it would create, a text
  longer than its field, a number larger than its field takes, a value of a
  field it keeps unique that a record sent before holds. Each is said once
  per object, with how many records it refuses. A record whose unique value
  one record of the target holds is counted as linked to it, as the run links
  it, and what hangs from it as the run sends it; a lookup at a record an
  earlier run of the configuration wrote names that copy, as in the run. A
  record in a currency the target does not hold active is said in the
  currency the run writes it in, its amounts converted, from the same
  preparation.
- A simulation checks the field types of both orgs as a run does, and stops at
  an object whose read fails, where a run would stop. It does not run the
  target's validation rules, duplicate rules or automations: a record one of
  them would refuse is counted as the run would send it. It lists, beside each
  object the run inserts, updates or upserts, the target's active validation
  rules on it -- name, the field each shows its error on, its message -- read
  from the target's Tooling API as Forge's pre-flight reads them, the field by
  its API name where a French org answers its label, and says
  when the target would not list them; on the results step and on the command
  line (`--dry-run`) alike. Each rule's formula is read too, five a request: a
  rule whose formula holds only on a change of a record (`ISCHANGED`,
  `PRIORVALUE`, a `NOT(ISNEW())` guard) is left out beside an object the run
  only inserts, and a note names it; an update or an upsert meets it, and it
  stays listed there, as does a rule whose formula cannot be read. A rule on the running user's profile or on a
  registration number's format refuses rows a simulation counts as written.
- It says what a run would meet before its first write, as the run measures
  it: the order it writes the objects in, the records it would write, counted,
  with what it would not write of them said right under the count
  (`writeCheck.notWritten`), those an earlier run copied that it leaves as they
  are, then the data storage, the API requests and the emails the target's
  automation sends, measured on what a run counts, against what the target has
  left, and whether the run writes, asks first or is refused. When it would
  write none of the records a run counts, it says it has nothing to write:
  with `--json`, `writeCheck.total` is `0` and `writeCheck.verdict` is
  `nothing`, unless a run would be asked or refused first. It asks the
  source, in one request more, whether the user SandForge reads it as has View
  All Data; without it, it says under the count "the user SandForge reads
  <source> as has no View All Data: what that user cannot see is neither
  counted nor copied", on Review and on the command line, and `--json`
  answers `writeCheck.readAs` -- `{"viewAllData": false}`, or
  `{"unread": "<why>"}` when the source would not say, said as permissions
  not read. It is never a refusal, nor part of the verdict. It
  reads whether the target delivers those emails as a run does, one or two
  requests, and says so; with **Checkpoint first**
  ticked, what the checkpoint would hold and cost, and the refusal a run would
  meet, nothing taken; and beside each object, the record type the target would
  give the records created without one, whose read-backs count among the run's
  API requests.
- On the command line, a dry run and a run alike say first what the target
  runs on the objects the run writes, from the read its gate makes, as
  `sandforge clone` says it: per object, what each write fires -- flows, Apex
  triggers, processes and workflow rules, with what of them sends messages or
  runs after commit --, its assignment and duplicate rules, the permissions
  that keep a flow quiet and what could not be read; or that the read
  failed, and why. With `--json`, a dry run gives it under
  `targetAutomation`, in the shape of a clone's.
- It writes nothing to the target, to the audit trail or to the sync history.
  Like a run it is listed in Live Operations, and its Cancel -- or the page's
  -- stops it before its next object. Each lookup is an API request: about one
  per two hundred records of an upsert, an update or a delete.
- A configuration never carries a simulation: a saved, scheduled or replayed
  configuration asking for `dryRun: true` is refused, so no run can be taken
  for one that only reports.

### Execution and Results

- Before anything is written, both orgs are described and every field a mapping copies unchanged is compared, and so is every field the write sends as read with its namesake (all the same-named fields when the object has no mapping). A field that cannot hold the other's type -- text onto a date, a number onto a checkbox -- stops the run with the list of mismatched pairs, and nothing is written. A mapping whose value a transform rewrites is not judged on its source type
- **Checked before its first write**, as Forge, Seed and Autopilot check theirs: the records each object's read returns are counted under its filter (`SELECT COUNT()`, a delta read from its watermark, the person accounts of an account or contact apart), less those an earlier run copied, and held to what the target has left: what it says, less half a MB for the rounding of that figure and what runs from this machine -- Sync's, the page's and the command line's alike, a seed's, a clone's -- wrote to it in the last 10 minutes, or are still writing, that Salesforce has not counted yet, each said beside it. Once its gate lets it through, a run is noted as still writing to its target until it ends, for the gate of a run started meanwhile to take off; then what it created, less what it deleted, until Salesforce counts it. Past its data storage (`/limits`, a record at 2 KB, a person account at 4 KB), or past the day's API requests it has left, whoever answers for the run, it is refused with nothing written, the refusal naming the requests that are not the run's own: a checkpoint taken first, the lease of its mute, the read-backs of the record types, the read of its deliverability. Its own count its writes and what it reads of the target from its gate on: who it writes as, the limits, the read of the target's automation, what an update or an upsert writes over, read before each call (a text key at its length escaped, each character a quote or a backslash), the rows the target refused sent again (two passes at most, counted at their floor: a call a pass), on a bidirectional run each object it updates or upserts read whole from the target (counted there under its filter, its describe and its pages of 1,000, and, of an object too wide for one statement to name its every field, each other group of its columns read by the ids those pages hold; from the panel, a read that fails for a passing reason is sent again whole, up to 3 more times, which its check says are not counted), the lookups it sets once the records they name are in -- an account's parent account, a record of an object a cycle of lookups writes after -- by updates of the rows that hold them, every row it creates counted and each call read first, the contact roles the platform wrote with the opportunities it creates, and, once its mute's lease assigned a permission set, the describes it reads again; on the command line, every request it sent the target before its gate, as counted, and `--json` gives, of a dry run as of a run, its API requests under `apiRequests`: what the gate priced it at (`estimate`), said apart under `parts` as seed and clone say it -- the run's own, the checkpoint, the mute, the read-backs, the deliverability read and `observe`, the read after the run --, against what the target had left, and `sent`, every request the command sent the target, counted as it sent them. Past `sandforge.safety.confirmAboveRecords` records, near that storage, when the storage cannot be read, past a daily email limit the target's automation -- read as Forge reads it -- would send against, or when what the target has left of such a limit, or its automation itself, cannot be read, a run started from the page, a re-run or a Quick Sync asks first, naming the records per object, the storage and the emails, those it could not count included; cancelled, or with nobody to ask, nothing is written. A scheduled or pipeline run, which nobody watches, is refused past a daily email limit -- each record past it would be refused by the Flow that sends -- and goes on otherwise, but for the emails below; the command line is refused past either limit. A refusal is recorded in the audit trail as stopped, with its code, and is no run of the history
- **The key of an upsert** -- an upsert matches on an External ID field, the Id, or a field the target's describe marks `idLookup`, such as `Contact.Email`; a field that is only indexed is none of them. On any other field the target refuses every record, so a simulation and a run say so before they write, naming the field: the run asks whether to leave the object out, and the command line and a scheduled run are refused.
- **Whether the target delivers those emails** -- when something that still runs may send one -- a flow, process or workflow rule with an email action, or one whose definition was not read, whatever the mute leaves -- the run reads whether the target delivers it, with one line of anonymous Apex that sends nothing, as the user it writes as, and never in a production org. On System email only or No access none goes out, and nothing is asked. On All email, or when the org would not say, the question opens on them: what may send, and where the emails go -- under `.invalid` for the records the run writes, unless it keeps their addresses, but not for their owners, the records the target already holds nor an address an alert names -- and its button reads **Execute and send the emails**: going on is the accord, and the audit trail records what the org answered and that the emails were accepted. A scheduled run is refused on such a target. A pipeline's Sync step goes on only when the Approval before it was approved. The command line is refused without `--accept-emails`: `EMAILS_NOT_ACCEPTED`, exit `1`, nothing written. An automation that could not be read asks the same way, what it may send being unknown. What an Apex trigger sends is read nowhere
- **What still calls production** -- into a sandbox, when something runs on what the run writes, the simulation and `sandforge sync --dry-run` name the Named Credentials, Remote Sites and outbound messages of the target that still name a production host, each by its scheme, host and path, and an outbound message the target's automation sends says where it goes: a line of information, which asks nothing more ([What still calls production](../forge-reference.md#what-the-target-runs-as-the-clone-writes)).
- **Checkpoint first** (off unless ticked), on the Simulate & run step and Quick Sync's estimate -- the run takes a checkpoint of each object it writes, whatever the operation, and each the target's flows that still run create as it writes them, files included, once its question is answered and before the mute's permission sets are assigned. A checkpoint holds an object whole: its cost is that of the tables, not of the records written, Simulate says it, and the question says it again where you can still cancel; Quick Sync, which simulates nothing, says it in the question. It leaves out Chatter posts, Knowledge article versions, users, permissions and setup, and what an Apex trigger or a flow SandForge could not read creates outside it, which a rewind leaves as it is. It is kept on this machine, unencrypted and readable by you alone, for the days `sandforge.checkpoint.beforeRunKeepDays` sets (7 by default, 0 until it is deleted), and listed on the Checkpoints page, marked **Before Sync run**. It is offered on a sandbox, a scratch org or a Developer Edition, and says why not on another target. A checkpoint refused or stopped as it is taken refuses the run, nothing written, and the page says why. A run that sent nothing deletes it, and says so; one that sent records keeps it even if the target refused them all, as a Bulk API job stopped may have written. The results and the history entry name it with **Rewind to before this run…**, which opens the preview of that rewind, and say what it takes that the removal does not. A run that asks for one is not queued while the org is offline. From the command line, `--checkpoint-first`, with `--checkpoint-keep-days <n>` and `--checkpoint-exclude-object <ApiName>`, repeated for more: `--dry-run` says what it would hold and cost and takes nothing, the refusal exits `1`, and the output names the checkpoint and the `sandforge checkpoint rewind` command that takes the run back, under `checkpoint` with `--json`
- Real-time progress bar with elapsed time
- **Pause** and **Stop the run** on the Simulate & run step, and on Quick Sync's run.
  Stop the run means what Live Operations' Cancel means: the run stops before its
  next object or batch, and what it wrote stays in the target org; it asks
  first. Pause holds the run before its next object, or its next batch of
  records -- a batch already sent, or a Bulk API job already closed, finishes
  first -- and nothing is written until **Resume**. A paused run is resumed
  from the page that paused it, or from Live Operations, where it is listed
  as paused and offers Pause and Resume too, its page open or closed
- Sequential per-object execution. With Grappe enabled and the source records,
  counted before the run, at or above `sandforge.grappe.autoActivateThreshold`,
  the run reports progress one partition per object over that same sequential
  loop -- nothing is split and nothing runs concurrently.
- That count costs API calls: one `SELECT COUNT()` per object of the run --
  two for an account or a contact, whose person accounts are counted apart --
  sent before anything is written, whether `sandforge.grappe.enabled` is on or
  off: Grappe's threshold is measured on the same count. Each counts against
  the org's daily API request limit, production included. An insert of a saved configuration that earlier runs wrote reads
  the ids its filter returns, and asks the target which of their copies it
  still holds, a request per two hundred.
- Per-object result breakdown: processed, succeeded, and failed counts
- A write of more than 200 records goes in one Bulk API 2.0 job, its rows
  with every field any of them carries. A field a row does not carry goes
  as an empty cell, which the platform reads as no value: an update leaves the
  field as it was, an insert gives it its default. Each row gets its own result
  back, with its record id, whatever fields it carries and whatever form the
  platform writes its values back in; a row the job answered nothing for says
  so, and names the records the job wrote that no row was matched to, which
  the SandForge output channel lists in full. A job cannot carry the header
  that lets a duplicate rule's matches be saved, so the rows a rule refused
  in it (`DUPLICATES_DETECTED`) go again through REST with it, 200 a call and
  only those: a rule that only alerts lets them be saved, one that blocks
  refuses them again, and the output channel says how many went again and
  were saved. A Frozen load, a clone from another org and a CSV import write
  through the same path
- A call a trigger of the target refuses for a Salesforce limit -- too many
  queries, CPU time -- goes again on its own: a record alone first, then in
  calls half as large, the size kept for the rest of the run on that object;
  the rows a Bulk API job's chunk of 200 was refused so go again through REST
  the same way, never at 200. Each call more is taken from half of what the
  target's daily API requests leave past the run's own, as its gate read them,
  2,000 at most, and the object's result says which trigger hit which limit,
  the size it went at and the calls it cost, as the output channel does once
  the write ends; a record refused even on its own stays refused, with what
  to fix. A call that threw once its retries were spent is never sent again
  smaller
- Per object, the records refused grouped by reason -- the status code and the fields it named, and under one code what the error catalogue explains apart, such as a lock a trigger's update met apart from the trigger failing, how many records, one example in the org's words, and what it means and what to do; a run keeps the refusals of the first 1,000 records refused per object, its history entry the first 50, and both say when they kept fewer than were refused

## Tips

- Use "Auto Map" on the Fields step first, then adjust the few fields that do not match
- Narrow the object set and batch sizes for recurring syncs -- a full run reprocesses the full scope; save a recurring one in delta mode to read only what changed
- Files travel with their records, never as objects: `Attachment`, `ContentVersion` and `Document` are not offered in the object picker, are absent from the prebuilt templates, and a configuration naming one is refused before it runs -- Bulk API 2.0 rejects base64, so such a run used to break past 200 records. Tick **Copy the files of these records** instead (see [Files](#files))
- Simulate before a run that updates or deletes: a delete cannot be taken back, an update can only by removing the run, and the simulation says how many records it would touch
- Always review PII warnings in the Review step before executing
- If sync fails on certain objects, check field-level security on the target org
