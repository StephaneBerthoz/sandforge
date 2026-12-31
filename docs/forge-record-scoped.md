# Forge: Record-Scoped Clone

> Clone a coherent graph of records from a source sandbox (partial-copy or
> full-copy) into a dev sandbox, without copying every row of every table.

## Why

Before: `Forge` with `inputMode: 'record'` _discovered_ the graph from a root
record, then ran `SELECT * FROM Object` — no `WHERE` — for every node. Starting
from a single Case on a mid-sized org, that copied hundreds of thousands of
records. Not a dev dataset.

After: execution is _scope-aware_. From the root record the engine follows the
transitive closure (parents through foreign keys, children through
reverse-lookup) and issues only SOQL carrying `WHERE Id = …` or
`WHERE FK IN (cachedParentIds)`. In a dry run on an internal test dataset
built around one Case, the scoped plan read under 1 000 records where the
unscoped one read about 262 000. That is one measurement on one dataset, not
a guaranteed ratio: the reduction depends on how wide the root's graph is.

Two kinds of children stay out. The records under a record of their own object
— an account's child accounts, a case's child cases, the contacts who report to
one — are not read: followed level by level, one account of a group would bring
the group. The run counts them, one level down and within the object's filter,
and says it among its notes: `2 Account records under those cloned were left
out: each names one of them in ParentId, and a clone does not go down a lookup
of an object at itself. A query that chooses those Account records as well
brings them, each under its parent.` Records the clone reads another way — the
child cases of a case, when both are the account's — are cloned, and their
lookup is set. Only what is under a record you chose, or under one of its
children, is counted: not the child accounts of an account the clone read
because a contact names it. When the source refuses the count, the note says
that those records were left out and could not be counted.

What goes with a record, and that the graph stops before, is counted the same
way: the lines, the contact roles and the team of an opportunity, the comments
and the emails of a case, the detail records of a custom object. A clone one
level deep reaches the cases of an account and not what was said on them, and
says so among its notes, with how deep a clone brings them: `2 CaseComment
records of the Case records cloned were left out: the graph of this clone stops
before CaseComment.` So does a clone whose graph met its cap on objects, or whose
template leaves the object out. What Salesforce writes itself with the record,
such as the owner's place in an opportunity's team, is not counted. The
relations of an email are the exception: they follow the email whatever the
depth, so that it is [tied to its contacts](#emails-and-who-they-are-tied-to).

An object of the graph is not always read under every record it goes with, and
what it leaves there is counted and said too. A record read by its id, because
a record of the clone cannot be written without it, brings nothing under it:
the deal of another account, on which a contact of the clone has a role, comes
without its lines, even where the lines of the account's own deals come. The
note says so: `3 OpportunityLineItem records of the Opportunity records cloned
were left out: the clone did not go down to OpportunityLineItem from the
Opportunity records they go with. A clone that starts from those Opportunity
records brings them.`

A filter you set on an object leaves rows of it out as well, and the run says
how many of those under the records cloned: `2 Case records under the records
cloned were left out by the filter on Case. A clone without that filter reads
them.` A clone of whole tables counts them among the whole table. The other
counts above stay within the filter, so no row is counted twice.

Tasks and events are read with those the org archived, which a query no longer
answers: through `queryAll`, `IsDeleted = false` keeping the recycle bin out.
The run says how many of those it read are archived, and a filter
`IsArchived = false` on the object leaves them out.

The catalog is the other exception to "children through reverse-lookup". A price
book, a product, a selling model, a price, or a category products are
assigned to and the catalog that holds it, that the clone only reaches
through a lookup (an opportunity's price book, a line item's price, the
category a product's assignment names) is cloned for what points at it and
brings none of the rows under it: it is read once
those records have been read, and the clone takes the prices its line items
use, the standard price of each of their products under the same selling
model, those products and their selling model options, the selling models
and the books the prices belong to. It writes them in the order the platform
takes them: products and selling models, their options, standard prices,
custom prices, then the lines. A clone rooted at a price book or a product
still reads the prices under it, and a product's assignments to categories,
with the category and catalog each names, written before them — not the
other assignments of those categories, nor the other categories of the
catalog. The catalog comes whatever discovery
reached: when it stops at its cap before the catalog, the run adds the
objects its records cannot be written without — a line's price, and that
price's product, book and selling model; an assignment's category, and that
category's catalog — and reads them the same way. One the graph holds and
leaves out stays out. The items of an activated order come the same way: the
order is written as a draft and activated once the rest is written, and the
platform activates no order without a product, so when discovery stopped before
the items the run adds them — those of the orders past Draft, and their prices.
An order in Draft needs none: its items stay in the source, and the run says how
many among its notes, with how deep a clone brings them.
The records read after the catalog, under what its rows
name (the classification a product is based on), can name rows of it in turn:
the catalog is then read a second time, by id, for those rows only, and they
bring nothing under them. That read also follows a row of the catalog to the
rows of its own object it names — a category's parent, then that parent's
parent — up the tree as far as the rows name, ten reads at most. A clone that
leaves price books out takes the standard book alone, and reads no price in
another book under a product.

An object excluded by name (`ExecuteOptions.excludedObjects`, the clone
command's `--exclude-object`) stays out whether discovery reached it or the
run would add it: its node is left out, and none of it is added past the cap.
What that costs is said, not written: a record that cannot be written without
one of its records — a line whose price is excluded, a price whose product is —
is held back, named per object in the run's errors and counted as failed, in a
dry run too; a row of the catalog that only such records name — a product only
lines held back sell — is held back with them, not read when they were held
back before the catalog's read, not written when after; and an order past
Draft left with no item the run writes stays a draft, said so instead of
refused its status. An object unchecked on the Forge
page is excluded the same way (the node carries `leftOutByUser`), for that
record's graph and not the next one's, and Review
says before the run what it costs, as far as the graph can tell before a row is
read; the objects discovery left out itself — its empty tables, and those it
could not describe or count — are only skipped.

## Pipeline

```
ForgeOrchestrator.discover()  →  ForgeGraph (BFS schema)
ForgePlanGenerator.generate() →  ForgePlan  (waves by level, each cycle one node)
ForgeOrchestrator.execute(graph, config)
  └ ForgeExecutor.execute(graph, source, target, onProgress, options)
       │
       ├─ if rootRecordId provided → scope-aware mode
       │    RecordScopeCache + ScopedSoqlBuilder
       │
       ├─ before the node loop: isObjectCreatable for every included object
       │    but reference data (target), on a dry run too, six describes in
       │    flight at a time. An object the target refuses is skipped: at most
       │    one row of it is read, into no scope, and it is an error only when
       │    the clone holds records of it — an object skipped whole, which the
       │    audit entry names, its count unknown. An object the target does
       │    not have (its describe answers `NOT_FOUND`, as it does for one the
       │    user the run writes as cannot see) is not read at all: once every
       │    row is read, its records under what the run read are counted in
       │    the source (`SELECT COUNT()` of the statements its read would
       │    send); none, it is only skipped, the run losing nothing; some, or
       │    a count refused, skipped whole, said once as not in the target
       │    org, with the count when there is one. A
       │    check that failed otherwise is reported for that object, which is
       │    still attempted. Reference data is matched by name, never
       │    inserted, so it is not asked about.
       │
       ├─ for each node (root-first, then topo; a node whose rows cannot be
       │  written without a parent whose turn is still to come waits for it,
       │  as the members of a cycle come in no order of their own, and a node
       │  read under such a waiting parent is read again under its rows once
       │  they are read — as is every node read before a parent put off
       │  because nothing had named it at its turn, or, when that parent is
       │  read after the catalog, every such node that cannot be written
       │  without it; what that adds is followed down the nodes read under
       │  it, three levels at most; neither the root's object nor the
       │  catalog is read again so):
       │    1. describeFields (source + target → intersect createable)
       │    2. ScopedSoqlBuilder.build → SOQL with WHERE (split into several
       │       statements when the ID lists outgrow one query URI)
       │    3. queryRecords(source) per statement, rows merged by Id
       │    4. (if reference-data object) ReferenceDataMapper.resolve(target by Name)
       │    5. seed cache (own IDs + FK values from results; an ID a lookup
       │       that can name several objects holds goes to the object its key
       │       prefix names); a record the rows cannot be written without, of
       │       an object whose read is over and did not take it, is read by
       │       its id, before anything is written (see "A record whose
       │       required parent was not read")
       │    6. clean records:
       │         - strip non-createable
       │         - strip Person Account __pc on Business Accounts
       │         - strip Name on Person Accounts (auto-computed); one the
       │           target takes as a business account keeps it, and goes
       │           without its person fields (see "Person accounts")
       │         - replace or leave out the picklist values the target
       │           would refuse, for the record type the row goes in with
       │           when the mapping knows it (see below)
       │         - omit nullified orphan FKs (don't send `null`); a lookup no
       │           write can set is owed nothing by the second pass, one
       │           only an insert sets is said to be left empty, never sent,
       │           and so is one at a record outside the clone
       │         - neutralize the email addresses and phone numbers, unless
       │           `keepContactPoints` (see "Emails and phone numbers")
       │         - apply RecordType mapping (DeveloperName)
       │         - anonymize the fields selected, with `anonymization`
       │    7. batch insert into target (never a person account's contact
       │       the target writes with its account: see "Person accounts");
       │       a row a validation rule, a restricted picklist or the lookup
       │       filter of a lookup the target lets be empty refuses on fields
       │       it names, or refused for an email address the target does not
       │       take, is sent again without them, each refusal in turn —
       │       as is a required parent copied from outside the graph, its
       │       picklist values checked first; a call that never reached the
       │       target, and a row it could not lock a record for, go again
       │       after a wait; an insert whose answer was lost is never sent
       │       again, an update is
       │
       ├─ once every node is read, before anything is written: a record the
       │    rows cannot be written without, of an object no node holds, is
       │    read by id with nothing under it, and so is what it cannot be
       │    written without in turn, five levels up at most; its object is
       │    written in a turn of its own, ahead of the rows that need it, and
       │    one the target refuses or lacks holds those rows back (see "A
       │    record whose required parent is outside the graph")
       │
       ├─ with `files`: before the first write, the files of the records read
       │    (the latest version of each document linked to one, and the
       │    attachments under them) are chosen, and their total checked
       │    against the target's FileStorageMB; after the records, each file
       │    is read and written in one request of its own (FileCopier)
       │
       └─ summary { successCount, failedCount, skippedCount, errors[],
                    readByObject[], failedReads[], files?,
                    fileContentFieldsLeftOut?, picklistValuesChanged?,
                    writtenWithoutFields?, sentAgainForALock?, articles?,
                    directRelations?, contactPoints, writtenBetween?,
                    notSentByObject? }
```

### Emails and phone numbers

Every row the run writes — a node's, and a parent copied from outside the
graph, by the orphan expansion or by its id — has its contact points
neutralized as it is cleaned, whether the run anonymizes or not
(`stages/ContactPointNeutralizer.ts`). Run into a client's sandbox, a clone
met record-triggered flows that email and text the contacts they are created
for.

- An email field's address goes in under `.invalid`, the domain kept from ever
  resolving: `jane@acme.com` becomes `jane@acme.com.invalid`, as Salesforce
  leaves the users' addresses of a refreshed sandbox — or under `.test`,
  reserved as well, when the target refuses `.invalid`: a validation rule
  that refuses the row for the field has it go again with
  `jane@acme.com.test`, once (`stages/contactPointForms.ts`), whether the rule
  names the field or shows its error at the top of the page
  ([below](#a-validation-rule-that-names-no-field)). One already
  under `.invalid` or `.test` is left; one the field's length cannot hold with
  the suffix becomes a short address of its own under `example.invalid`.
- A phone field's number becomes a fictional one of the mobile range kept for
  fiction, drawn as the Frozen dataset draws its numbers: the same number gives
  the same one throughout the run, another in the next, and two numbers never
  the same one. In a field the target holds unique, whatever the source holds
  and whatever name a field map writes it under, a number typed two ways —
  `0171/3920012` and `01713920012` — gets a second one where both would have
  read the same: the target refused the second record. It is written in the layout of the number it replaces — its
  spaces, dots, dashes and parentheses, as many digits — so that a target's
  format rule the source number met is met: `+33 1 23 45 67 89` becomes
  `+33 6 39 98 XX XX`, `01.23.45.67.89` becomes `06.39.98.XX.XX`. A number no
  form of the fiction is as long as, `0171/3920012`, becomes `+3363998XXXX`, or
  the national form, `063998XXXX`, in a field too short for the country code.
  Past the 10 000 numbers of the range, a number is left out, its field empty,
  and counted (`numbersExhausted`). A validation rule that refuses the row for
  the field has it go again with the same number in up to three other
  layouts — `+33 (0)6 39 98 XX XX`, `+33(0)63998XXXX`, `+3363998XXXX` — then
  without the field; the summary counts, field by field, the rows written
  under another form and those written without it (`refusedForms`). It counts
  too the addresses and numbers that reached no one already and were left as
  they are (`alreadyUnreachable`).
- A text field whose API name gives it to either — `Notification_Email__c`,
  `SMS_Number__c` — has each address, or each run of seven digits or more, in
  its value treated so; a checkbox or a picklist named like one is left alone.

`keepContactPoints` writes them as read. Anonymization runs on the values
already neutralized, and writes an email field's address under
`example.invalid` or `.invalid`, never `example.com`, and a fictional number in
a phone field whose method leaves one — the default mask, a fake, a shuffle,
the format redrawn — never the last digits of the real one. The summary's
`contactPoints` says whether the run neutralized them, and per object and
field how many values, of the records the target took alone; a dry run counts
those of the records it would write.

`readByObject` is, per object, the rows the run read to clone — on a dry run,
the rows it would insert — the standard price book left out and the standard
prices it adds counted in. The results measure what the run wrote against
these, not against the graph's counts: discovery counts each whole table, of
which a record-scoped clone reads a few rows. An object the run did not read —
left out, skipped before its read, or whose read failed — is not listed.

A run stopped before its end names, under `notSentByObject`, the records of each
object it had read and never sent. The results and `sandforge clone` say them, and
the objects the run did not reach, of which it had read nothing (`notReached` in
the `result` of `--json`).

A dry run goes through the write stage as a real run does, with a writer that
writes nothing: each object ends on `Simulated Account: 3 would be inserted, 0
failed`, its counts what a real run would insert, link, hold back and fail, and
the summary's `gaps` says what the target would refuse or change, row by row
(see the quickstart's "Simulate a run"). The ids it gives the rows it would
have written stand in for the target's while their children are cleaned, and
never leave it: its `remapTable` keeps only what it found in the target.

`failedReads` names the objects whose read failed. A record-scoped run never
learned how many rows its scope held of them, so their `query` error counts
none and `failedCount` leaves them out; a run of whole tables counts the table
it meant to read, no more than `maxRecordsPerObject`. Either way a failed read
is a failure of the run: it ends partial when it settled other records, and
failed when it settled none. The run's history entry keeps them under the same
name, and its results name them in a line under their first sentence; the
success rate, in the run's detail, counts the records read and so leaves them
out. So is an object skipped whole — for a
failed parent, or because the target takes no insert of it while the clone
holds records of it — though its report may count none: the run ends partial
or failed the same way, where it ended a success beside an audit entry naming
the object skipped.

An order or a contract the target will not take back past Draft once the rest
is written stays the draft it was written as, and the run ends partial: the
records are in the target, counted among the created, and an error of their
object marked `leftDraft` counts them, names three with the status each had in
the source, and gives the target's reason and how each gets its status: a retry,
the run that takes this one up, or its Status set in the target. The statuses go
in smaller calls when a limit refused them together, again after a wait when a
record was locked, and once more at the end when the target went and came back. A
run that stops before giving them back names its drafts the same way; an
activated order a retry had not set back to Draft when its target went, or when
you cancelled it, is not one of them: it keeps its status, and Resume sets it
back. Those left drafts because the run excludes what their status needs are
named the same way, unmarked: the run does not end partial for what you chose.

An order or a contract someone gave another status since it was written, one
cancelled for instance, keeps it: each call reads its records right before it
goes, and gives the status of the source only to those still in the draft the
run wrote. The run names the others in a note of their object
(`valuesSetSince`), and does not end partial for them.

The platform activates an order on one product, however many the source holds.
An order the run activated short of a product the target refused, or that the run
held back, is named in a note of its object, with how many products it lacks: the
part that takes up a stopped run names those of the parts before it too. Settle
why the products were refused first. In VS Code, **Retry failed** then sets the
order back to Draft, writes them and activates it again. The command line has no
retry of a run whose records were refused: delete what the run created with `--remove`,
then run it again. The run ends partial for the products, counted under their own
object.

A Knowledge article (`Knowledge__kav`) is created as a draft whatever its row
says: the platform takes its publication from no insert and no update. Once
everything is written, the run asks the source which of the articles it wrote it
holds published, and the target which of those are still drafts, and publishes
each, a request of its own: whoever its channels show it to in the target reads
it. Those the source holds as drafts or archived stay drafts. A dry run counts
both, and the result says them per object (`articles`). An article the target
does not publish, for want of the right to, stays a draft and is said as an
order left one is, `leftDraft` and the reason: `--resume`, or a retry, publishes
it once the target lets it. A removal deletes the article, published or not.

A call that throws can leave rows of an object unsent while the run goes on to
its end. The rows that cannot go without one of them are held back with it,
and an order whose products were left unsent stays a draft, marked `leftDraft`:
activated, it would take none of them. The run that takes this one up
(`--resume`), or a retry, writes them all, copies the files they carry, and
gives the order its status back. A command line run that ends with drafts the
target would not activate is taken up the same way, once what refused them is
settled: its last line says how many of each object, with the `--resume` that
gives them their status. One whose status went in a call the target never
answered may have it: it is counted apart (`perhapsDraft`), and the results, the
report copied from them and the step of `sandforge env` say "may still be a
draft" of it, never "left as drafts". A run taken up reads
in the target which of the records the run before it owed a status are still
drafts, and gives it to those alone: what an update of an order fires never
fires twice for it. A file whose call was never answered is said apart: the
target may hold it, and the run that takes this one up looks for it there before
it sends it again.

A run asked to copy files reads every object before it writes one, whatever
its input mode: the files are measured against the target before anything is
written, which needs every record read. A file is published on the first
cloned record it hangs on and linked to the others; a file over the cap, one
kept outside Salesforce, or one hanging only on records the run did not create
is left out and listed. Each copied file is recorded under its document
(`ContentDocument`) or as an `Attachment`, so deleting the run's records
deletes it. While the run anonymizes, `files.acceptedAsIs` must say the files
are copied as they are, or the run is refused before it reads anything.

A field whose describe type is `base64` holds a file's content, and a read gives
the address of that content instead. No such field is read or written, on any
object, including an optional parent fetched from outside the graph; the ones
createable on an object with records to write are listed per object in
`fileContentFieldsLeftOut`. Files and attachments never reach the graph: their
content is the files stage's.

A picklist value is checked against what the target allows before its row is
written. The describe lists a field's active values for every record type at
once; a restricted picklist refuses at insert a value the record's type does not
keep, and a dependent one a value its controlling value does not allow
(`INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST`). For a row whose record type the run's
record type mapping translates — known, then, in the target — each restricted
picklist value is checked against the values that record type keeps, and a
dependent one against those its controlling value allows, as that value is
written. The target's UI API answers both for every picklist field of a record
type in one request (`ui-api/object-info/{object}/picklist-values/{recordTypeId}`),
made once a run per object and record type, and only when a row of it holds a
value in a restricted picklist it is written with, or a stage or an order status
the field does not list. A value the target would refuse is replaced by the
record type's default for the field; in a field the target requires and the
record type sets no default for, by the first value the record type allows,
since the row cannot go in without one; and otherwise it is left out. A
multi-select value keeps the values of its selection the record type allows,
and is replaced or left out only when none is left. Any other value of a
restricted picklist — the row's record type not mapped, or the field left out of
the record type's answer — is checked against the field's active values, one
value of a selection at a time, and when it is not one of them left out, or
replaced by the first of them in a field the target requires; so is a
value of a field whose describe does not say whether it is restricted. A row
that names no record type the target knows goes in with the one the target gives
the user the run writes as: in such a field, the first value that type takes
stands in its place, the type read for it then, and the first of the field's
values where the target does not say. An
unrestricted picklist, single or multi-select, and a combobox keep the value
read: "The API doesn't enforce the list of values for advisory (unrestricted)
picklist fields on create() or update()", and the target adds a value it does
not hold to the field as an inactive one (Object Reference for the Salesforce
Platform, Picklist Field Type). The standard picklists whose values are records
of an object of their own — a case's, a lead's, a contract's or a solution's
status, an opportunity's stage, a task's status and priority, a partner's role —
the statuses whose values carry a category the platform acts on — an order's,
a work order's, a work order line item's, a service appointment's — and a
campaign member's, one of its campaign's statuses, are checked as a
restricted picklist is all the same: the describe calls them
unrestricted and the API takes a value they do not hold, but no record says
what such a value does — whether it closes the case, the probability it gives.
Left out, the value takes the target's default. An opportunity's stage and an
order's status have none, and the target requires them: a value it does not list
is replaced by the first the row's record type keeps, or the first of the field's
list on an object without record types. Under `upsertMode`, what stands in the
place of a value — the record type's default, yours, the first it allows — and
the default you set for a field a row leaves empty go to the rows created and to
those the target holds with nothing in the field: before the write, and in a dry
run, the target is asked what the records it holds under the keys of those rows
hold there, 180 rows a statement at most, and one that holds a value keeps it, an
opportunity won in the target its stage. The line and the result say so
(`keptInTarget` in `picklistValuesChanged`). When the target does not answer, those
rows go without the value, and the lines name the refusal. A record type
whose values could not be read is said once, in a `scope` report of the object
that counts no row, and its rows are checked against the fields' values; so is a
field its answer leaves out that its rows hold a value in. What a write did not
send as read is said on the object's line — `Completed Quote: 2 succeeded, 0
failed, picklist values not written as read: Status__c on 1 row: "Old" not
allowed for record type Retail, replaced by "New", the default of record type
Retail` — and listed per object, field and reason in `picklistValuesChanged`.
The rows are counted written or failed as the target answered them. A required
parent copied from outside the graph (`expandOrphanParents`) is checked the
same way, against the record type the mapping gives it, read once a run with
the run's own; what it changes is listed under its object in
`picklistValuesChanged`.

A run that anonymizes empties a picked gender or country, and where the target
requires the field the row takes a value of its list instead, the same for every
record of its record type: `picklistValuesChanged` names it too, its `reason`
`anonymized`, its `values` empty — what the records held is not said — and the
value written as `replacedBy`. Of a field the anonymization writes over, a value
the target does not take is named nowhere, nor among the gaps of a simulation: no
row sent holds it.

The check can let through a value the target then refuses. A record type that
was never given values of a field takes none of them, while the UI API answers
the field's every value for it; the record type's metadata (Tooling API
`RecordType.Metadata.picklistValues`) is no surer, holding no entry at all for a
field whose values a record type takes as well as for one it takes none of. No
read before the write tells the two apart: the answer to the write does, and
the row is written again without the field, or, where the target requires it,
with a value its record type takes there (below).

Once the run has written, it reads back from the target the `CreatedDate` and
`LastModifiedDate` of every record it created — the `SystemModstamp` of an
object whose audit dates both orgs let the run's user set, as the clone then
copies the source's — and keeps the earliest creation and the latest stamp as
`writtenBetween`, a stopped run included. A run whose dates could not all be
read back is left without it. Deleting the run's records compares the org's
dates with those, and with the org's time as the removal starts, never with
this machine's clock; a run without `writtenBetween` is dated by when it was
recorded, read on the org's clock.

The removal deletes children before their parents, and the org refuses some
records while one the removal reaches later stands. Run for real on a sandbox,
a catalog clone's selling model options were refused (`UNKNOWN_EXCEPTION`,
"associated with an active price book entry") while the active prices they
are sold under stood; the prices went next, and the options, the products and
the products' classification stayed until a second removal deleted them. Once the
rest of its plan has gone, a removal sends every record the org refused once
more, whatever it refused it with, with the records held back for one of them,
and what the org still refuses for records hanging from it again while a round
of tries deletes something more. The second answer counts: deleted, already gone
(`ENTITY_IS_DELETED`), or refused again, in the org's words of that answer.
The object's reasons say what the second try changed — `Refused at first, sent
again once the rest had gone: 35 deleted.` — and the run's line, its audit
entry, what is left of it and the clone command's `--remove` count the records
as that try left them. What is still refused is then read back: a record the
removal read before its first delete and no longer finds went with a parent,
and is already gone; when the read fails, it stays refused, said not checked.
A record of an object the removal could not read is counted refused, with
why, and never sent nor taken for gone: one out of the session's sight comes
back from a query no more than a deleted one. A record the first read of its
object does not find is looked for in the org's recycle bin: there, it is
already gone; nowhere, it is not visible to the user the removal runs as.

A removal deletes what the run created, and nothing the target's automation
wrote in answer. Run for real into a client sandbox, a clone of 1 284 records
made the target's automation create some 585 more in the same minute, as the
run's user — 484 feed items, 66 assets a Case flow created for each case, 35
tasks — which no remap held: some went in cascade with their parents, the
assets stayed. A removal asked with a sweep (`ForgeRunSweep`) first looks,
before the run's own records are deleted, for what the run's user created in the run's
window that the run's id map does not hold — with the sweep after them, a task an
asynchronous path opened under a cloned contact after the run's last write
kept the contact back as a record that stays: the window is `writtenBetween`,
from a second before its first date (the org dates a record to the second) to
a minute after its last (an asynchronous path or a queued job writes seconds
after the save); the user is the creator of the run's records, read from the
org or its recycle bin; the objects are those the run wrote, `Task`, `Event`,
`FeedItem`, `FeedComment`, `EmailMessage`, `ContentDocumentLink`, `Note` and
`CaseComment`, and those the record-create elements of the target's flows on
the run's objects create (`ForgeTargetFlow.creates`), with the flows whose
metadata was not read and the Apex triggers said, as no metadata says what a
trigger creates. An object that keeps no creator or creation date —
`ContentDocumentLink` — is said and not looked at; past 10 000 records, an
object is said and left. Every row the org answers is checked again against
the user and the window before its delete is sent. The sweep is refused,
deleting nothing, when the run's user created records in the window, tied to
nothing of the run, on objects people fill by hand (`Account`, `Contact`,
`Lead`, `Opportunity`, `Case`, `Campaign`, `Contract`, `Order`, `Asset`,
`Product2`): hand work, likely, which could not be told from what the
automation created. Of a run a call of which got no answer, some may be what
the run wrote itself: the most it can have written is said beside the count. Production Guard judges its deletes as the removal's;
a record changed since the run by anyone but a removal of it stays unless the
request includes what changed; children go before their parents, and a stop
is honoured between two calls. The removal makes the sweep once it has read
the run's records, before its own first delete (`RunRemovalOptions.sweep`): a
child the sweep deletes under one of them restamps that record when a roll-up
summary counts it, and read after the sweep, the record was a change since the
run, which the removal kept. The result says per object what was found,
deleted, already gone, kept and refused, the run keeps its counts (`sweep`),
and the audit trail records it as a `cleanup_delete` with a `sweep` detail.

#### A validation rule that names no field

A rule shows its error at the top of the page unless told otherwise, and its
refusal then names no field. On a row the run wrote an address or a number of
unreachable, it is read by its words (`stages/refusingRules.ts`): the target's
active rules of the object are listed through its Tooling API, once a run, and
the formula of those whose message is the refusal's is read. The addresses and
numbers that formula reads go in their other forms, all of them at once, then
the row goes without them, never without one the target requires. Two rules of
one message are read together. A rule that reads none of them refuses the row
whatever form they are in: the row is not sent again. A rule shown on another
field of the row has the other forms of what it reads tried first, then the
row goes without that field.

A message that is that of no rule read — a trigger's `addError`, a rule
translated into the language of the user the run writes as, a formula the
target keeps to itself — has every address and number of the row tried in
their other forms, and the row never goes without one of them on a guess. The
row's sample says which rule it was, what it reads and what was tried.

Such a message may also be a duplicate check's, which another form would get
the row past. A refusal that quotes one (`DUPLICATE_VALUE`,
`DUPLICATES_DETECTED`) has the row sent no more. For any other, on no field or
on an address or a number itself, the target is first asked whether it holds a
record with the value the row was sent (`stages/valuesHeld.ts`), the record an
update or an upsert writes over left aside: when it does, the row stays
refused, and its sample names that record. A refusal on no field is not tried
again either when that read fails. A field no query filters on is not asked.

A rule may also read a formula field of the record (`NOT(Email_Is_Fine__c)`),
which reads the address for it. The describe of the target tells such a field,
and the run does not follow it: every address and number of the row is tried in
its other forms, and the row then goes without those the rule reads itself,
never without another. A custom field the target does not describe to the user
the run writes as is taken for one. A masking writes every phone and email of
such a record another way, then empties them.

These reads are one request per object, one per rule met, the describe of the
object when the run does not hold it, and one for the values of the rows a call
left refused, made only when such a refusal comes; the rows sent again are
bounded as those of a rule that names its field.

## From a query, or several records

A clone from a query (`ForgeConfig.queryScope: 'records'`: the SOQL tab, the
clone command's `--query`) or from records named one by one (`--record`
given more than once) is the clone of one record for each of them, run as
one (`ExecuteOptions.roots`, `stages/QueryRoots.ts`). Each root takes what
the clone of it alone would copy — its parents through foreign keys, its
children through reverse lookups — into one `RecordScopeCache`, so a record
two of them share is read and written once, and a record of the roots'
object that one of them names comes as a parent, as the clone of one record
brings it. The query's WHERE chooses the roots and filters no other read: no
object they reach is read from its whole table, nor held to 200 rows.

- **The roots first.** Before any other read, the executor reads the roots
  by a statement of its own, never the query as typed: their ids alone,
  under the query's WHERE and the object's own filter (`objectSoqlFilters`),
  in the query's order or by `Id`, to the query's LIMIT when the run takes
  that many and to one past the most it takes otherwise (`maxRoots`, the
  command line's `--max-roots`: 200 unless given, `FORGE_ROOTS_MAX` 2 000 at
  most). A row
  past the most refuses the run (`ROOTS_EXCEEDED`) rather than cut it at an
  order nobody chose, and no row refuses it too (`NO_ROOTS`); without an
  ORDER BY the roots are read by `Id`, as a LIMIT with no order would choose
  others each time. The command line sends that statement before discovery
  and hands the executor the ids it read (`ForgeRootsOptions.chosen`), which
  sends it no more: a query past the most, or choosing none, is refused on
  that one request of the source, nothing of the target read. The panel
  reads them before Discover (`forge:previewRoots`), and holds Discover while
  they are more than a run takes. The way through names the newest by
  `ORDER BY CreatedDate DESC, Id DESC`: by the date alone, records made in
  the same second come back in an order that changes with the WHERE. The
  query is read by `soqlRootQuery` of the shared
  package, the one parser the panel, the extension and the command line
  use: a GROUP BY, HAVING, OFFSET, FOR, WITH, USING SCOPE, UPDATE or
  aggregate, an alias that does not lead back to the object, or a WHERE,
  ORDER BY or LIMIT past the rules, is refused before anything is read
  (`ROOTS_QUERY_REFUSED`, exit `2` on the command line).
- **A root that is not there.** Once the roots' object is read, a root the
  source did not answer leaves the scope before anything is read under it
  (`stages/RootsRead.ts`): kept, its children were written under no parent.
  Of records named by id, those the filter on their object leaves out are told
  from those the source does not hold (`ForgeRunRoots.outsideFilter`, `gone`),
  and a run left with none is refused (`NO_ROOTS`), as the clone of one record
  is. A resume and a retry keep theirs: what is under a root they wrote still
  goes to the record written.
- **A root no run writes.** The copy of an event in an invitee's calendar, and
  the row of a whole series, are left out when a clone starts from them too
  ([below](#events-the-users-they-invite-and-series)), and so is another record
  Salesforce writes itself: a tracked change, the relation of a task or an event
  with what it is about, an email's with an address alone. Each is out of the scope
  as the others, and named in the result with which it is
  (`ForgeRunRoots.notCloned`, `stages/rootsNotCloned.ts`). A run that read no
  other root is refused before the write, a dry run too (`NO_ROOTS`, its
  `roots.notCloned` saying which they are).
- **Fixed once read.** A dry run keeps the ids it read as a plan
  (`roots/rootPlanStore.ts`): one JSON file of the org, the fingerprint of the
  run's choices, the query, when they were read and the ids sorted, with their
  SHA-256, the owner's alone (0600, in a 0700 folder; on Windows, as private
  as the folder it is in, which [the FAQ](faq.md#what-does-sandforge-keep-on-my-machine)
  explains). The panel keeps it in
  `forge-roots/<fingerprint>.json` under the extension's storage, for a day;
  the command line in the file `--roots-plan` names. A run given the plan
  writes those ids and reads no query: one deleted since is said gone, never
  failed; a plan of another org, whatever its alias, of another query or other
  records, or whose ids no longer give its SHA-256, is refused
  (`ROOTS_PLAN_MISMATCH`), and one not there (`ROOTS_PLAN_GONE`); a plan a day
  old has the query read again, and the result says what it held
  (`roots.readAgain`). A table emptied or filled in the source since refuses
  nothing, and the run still takes the plan. The roots go into the
  journal on a line of their own (`ForgeRunStore.nameRoots`, read back by
  `ForgeRunJournalRead.roots`): a resume writes them and reads no query, and
  `--roots-plan` does not go with `--resume`. A retry writes the roots of the
  run it retries, from its journal while it is kept, else from its entry in
  the history (`roots.ids`), whatever their age, and is refused when neither
  keeps them (`RETRY_ROOTS_GONE`).
- **Two bounds.** A clone from records reads everything before it writes,
  and holds it. Before each object's statements go and once each object is
  read, the records it holds in all are held to `FORGE_ROOTS_READ_TOTAL`
  (50 000, the command line's `--max-read-total` lower), and the requests it
  sends the source to a tenth of what the source has left today, 2 000 when
  it will not say. Past either, the run is refused with nothing written
  (`READ_BOUND_EXCEEDED`, `API_BUDGET_EXCEEDED`).
- **What the result says.** `ForgeExecutionResult.roots` (`ForgeRunRoots`):
  the roots' object, where they came from (`from`: the query, a plan, or
  records named), how many were asked and read, written, linked to a record
  the target held, refused with the target's reason, and gone since; each
  root's id with its copy's in the target (`ids`, 2 000 at most), which the
  results export as a CSV file and the command line gives with `--json`;
  and of a retry, that it wrote the roots of the run it retried
  (`ofTheRunRetried`). `reads` counts what reading what they reach sent the
  source, and each entry of `readByObject` says how its rows came in
  (`origin`: chosen as roots, read under the clone's records, named by
  them) and the objects they were read under (`readUnder`): a parent read
  by id brings its other children, as in the clone of one record. A
  verification counts the roots the target holds (`verification.roots`,
  `--verify`).
- **The question before the write.** When the run asks before it writes,
  its question opens on the roots and where they came from
  (`WriteConfirmation.roots`): "Clone 37 Account records and what they
  reach, from SRC to TGT: 412 records of 9 objects (roots of the simulation
  of 14:02)", or the roots the query chose at a time, those of the run
  retried, those a resumed run's journal names, or records named one by
  one.
- **One writer of a journal.** Every clone that writes holds a lock beside
  its journal (`ForgeRunLock.ts`, `<journal>.lock`) from before its first
  line to its part's end, and a removal holds it while it deletes: a
  removal, its preview, or a resume of a journal another process holds is
  refused before any org is read, naming that run, where it was started and
  how to stop it (`RUN_WRITING`). The lock goes as its process exits,
  `process.exit` included; one a killed run left is named by its file, to
  delete when no SandForge run is under way on its machine.

## ExecuteOptions

| Option                 | Default                                  | Effect                                                                         |
| ---------------------- | ---------------------------------------- | ------------------------------------------------------------------------------ |
| `rootRecordId`         | —                                        | enables scope-aware mode                                                       |
| `rootObjectApiName`    | —                                        | resolved from `recordId` keyPrefix; required with `rootRecordId`               |
| `dryRun`               | `false`                                  | runs every step except `insertRecords`, used by the recipe                     |
| `referenceFallback`    | `'nullify'` (scoped) / `'keep'` (legacy) | what to do with FK fields whose value isn't in the IdRemapper (see below)      |
| `recordTypeMappings`   | built by the extension before each run   | array of `{ sourceId, targetId, developerName }`; built via `RecordTypeMapper` |
| `maxRecordsPerObject`  | — (no cap)                               | `LIMIT N+1` on every query; a row past N names it in `cappedObjects`           |
| `referenceDataObjects` | `['BusinessHours', 'OperatingHours']`    | objects to map by Name, any case, or by the same id, instead of cloning        |
| `files`                | — (no file read)                         | `{ maxFileBytes, acceptedAsIs }`: copy the files of the cloned records         |
| `keepContactPoints`    | `false`                                  | write email addresses and phone numbers as read; off, each is neutralized      |
| `stream`               | — (every node read whole)                | a run of whole tables read and written page by page; see below                 |
| `roots`                | — (one root, `rootRecordId`)             | the records a query chooses, or records named one by one; see above            |

`stream` is how a run of whole tables reads: each object with the org's
cursor, in the order of its ids, each page written before the next is read,
so the run holds a page of rows whatever a table holds. Its gate is shown a
count of each table before anything is read (`ForgeWriteBoundary.counted`),
less the rows the run it retries or resumes wrote and an object held back
whole for a record type, each said apart (`leftOut`); each object ends on one
line and its failure is judged on all its pages. A record type closed to the
user the run writes as holds an object back whole before its first page, as a
run that reads it whole holds it: `SELECT RecordTypeId, COUNT(Id) … GROUP BY
RecordTypeId` under the run's filter, asked when the target has such a record
type. `onPage` is told, as each page is written, what it created and the last
id it read. `ceiling` is the most rows of one object it reads
(`sandforge.forge.maxRecordsPerObject`). A run that upserts (`upsertMode`)
matches every page of an object by one external id: before the first page,
it reads the id and the external ids of every row it reads of the object,
from the first row and under the object's filter, and keeps the first
external id whose value each row holds and no two share, as a run read whole
picks it over all its rows; a page whose rows as written repeat a value an
earlier page sent, or leave one empty, is inserted. A record-scoped run, one
that copies files, and one whose graph holds emails, read every node whole as
before; so do the catalog, the tasks and the objects mapped by name within a
streamed run. `pageSize` cuts the pages to a size of its own: a test seam, and
the clone command's `SANDFORGE_FORGE_PAGE_SIZE` diagnostic, under which a
record-scoped run reads its statements through the cursor too.

`stream.store` is the run's journal (`ForgeRunStore`, one `.ndjson` file a
run): every mapping the run registers — created, linked to, written over —
each object's checkpoint as a page is written, the ids it read and did not
write, the lookups owed to the second pass and the statuses owed to the end
go to it as they happen, one line each, instead of into memory, and the run
looks them up through an index of a few bytes a record, which holds no id,
and a cache of the records asked for last. The second pass and the statuses
of a run read in one pass go through what the journal owes a page at a time
(`secondPassPageSize`, 2 000 lookups; a test seam): a record owing lookups in
several pages is told from a first read of them and gets one update, sent
once the last page is through, and two values of one of its lookups are said
as a conflict wherever they were owed. What a call's answer created goes to
disk, with the lookups and the statuses its records owe, before the run
awaits anything else: a process killed right after it leaves them to link to.
A run that reads every node before it writes — one from a record — owes its
lookups to the journal too, and says there which it filled in
(`["p", id, field]`): a part taking it up owes again the rest. Past
`stream.summaryBound` mappings (50 000, `SUMMARY_IDS_BOUND`, at the command
line; 2 000, `HISTORY_IDS_BOUND`, in the extension, whose history entries live
in VS Code's global state) the summary carries the counts and none of the ids
(`remapInJournal`); the extension's history entry and removal plan then name
the journal and its part (`journalId`, `journalPart`, `inJournal`) and every
reader of the ids reads them there. Opened on the journal of a run that
stopped — a cancel, a failure, a process or a window gone — the executor goes
on in it as a part of its own: each object read after its checkpoint
(`resumeAfter`), or, from a record, its scope read again, a row an earlier
part registered linked to and never written again, the lookups and statuses
the earlier parts still owed given with this part's own, and none of what
they wrote counted as this part's. The rows they lost of an object read after
its checkpoint are kept there too (`lost`: how many, and the target's status
codes, never its words): this part reports them (`refusedEarlier`), fails none
of them, ends `partial`, and holds back a row that needs one of them. The extension keeps the journal of every
run that writes, and of one that stopped offers it to be taken up where it
stopped from the run's results, **History** and Live Operations
(`forge:resume-run`): refused when the org it wrote to is no longer that org,
or when the run would be set up otherwise; a journal a closed window left is
listed among the recent runs, interrupted. It drops a journal that ended once
neither the history nor a removal plan names it. The clone command keeps the
journal of every run that writes (`--resume`).

`'keep'` holds for the records the run does not write, whose ids a sandbox
refreshed from the same production can share with the source, and that the
target holds: before the write, in a simulation too, the target is asked which
of the ids of its lookups it holds, the tasks and events it archived among
them, 200 ids a read, each asked once a run, of the object its key prefix
names, and counted among the run's calls. A row
naming one it holds none of goes without the lookup, said on the object's line
and among the run's errors, or, when it may not leave the lookup empty, is held
back for want of its parent before anything is written for it; between two
unrelated orgs, carried, the source's id had the target refuse the row. An id
whose object cannot be told, among more than five its lookup can name, is
carried as read, and a run that copies orphan parents copies a required one
rather than hold its row back. A lookup at a record of an object the run writes
is emptied at insert and filled in by the second pass whichever fallback is
set: kept, a cycle's lookup at a record written after it named the target's own
record rather than the copy, or nothing, and the platform refused the whole
row. One that can name several objects, at a record the run turns out never to
have read, as one its filter left out, is asked of the target before that
pass: filled in with the id it was read with when the target holds the record,
left empty and said when it does not. The plan's cycles say so for either kind
of run.

A lookup no write can set — neither createable nor updateable, as a person
account's `PersonContactId`, a quote's `AccountId` read from its opportunity,
or a converted lead's account — orders nothing: the platform fills it.
Discovery keeps its edge, which a scoped read follows to the rows under a
parent in scope, and marks it `settable: false`; the write order and the
plan's cycles leave it out, a parent that fails takes nothing down through it,
and the second pass owes it nothing. Where discovery did not walk the child's
lookups, the fields the run describes say it.

The second pass fills a lookup in by an update, as the user the run writes as:
what it is owed is read from the target's describe of each object written —
the one the run reads for its field sets, so no request more. A lookup the
user the run reads as may not set and the target's may is owed to it, even at
a record already written, which the insert could not carry; one the target's
user may not update is not, where its update was refused with the row's other
lookups in it. A lookup only an insert sets — createable, not updateable, as an
email's case or a master-detail whose parent cannot change — is written with
its row or never. Discovery marks its edge `insertOnly`, and the write order
puts its record first wherever the required lookups leave the order free,
breaking ties before the optional lookups do; it is no required edge, and a
row still goes in without it. In a cycle of such lookups, or against a required
one, one is written before its record whatever the order: the second pass
sends no update for it, says it is left empty (`Lookup 'X' left empty: only an
insert sets it, …` among the lookups set once every record is in), and so does the plan's cycle. The target is
asked first which are empty still: an opportunity's contact is that of its
primary contact role, which the platform sets as the run writes the role. So is
it asked of a row the run retried wrote, which no update can fill in either.

Minutes go by between the insert of a record and that update, hours in a clone
of a whole org, and anyone may open the record meanwhile. So each call reads
its records right before it goes, one read a call of 200, and fills in only the
lookups still empty: the update is held to that read, and the target refuses
alone the record someone changed after it, which is read again. A lookup
someone set stays, whatever user they are; the run names it, and it makes no
run partial. One the target's own automation gave as the record was created,
nobody having written to it since, gets the run's, as it did. An update that
goes as a Bulk API job carries no such date: its records are read right before
the job, and what someone sets on them while it runs is written over. The same
goes for every write of a run to its own records
([what someone types while a run writes](forge-reference.md#what-someone-types-while-a-run-writes)).

A field the user excluded is owed nothing: never written, neither at insert
nor by the second pass, which filled it in once its record came after. A
renamed lookup is owed under the name the target has, the one the field map
writes it under, on every path: the insert, the second pass, and a row the run
retried wrote. Written to a lookup of the target, a lookup at a user or a queue
follows the rule of one the map leaves under its name
([owners](forge-reference.md#whose-the-records-go-in-as)): a clone of records
sends it empty under its default `--owners me`, which the results count, and for
the same user of the target, or empty, under `--owners same`, which keeps the
user; a clone of whole
tables or of the whole org carries it as read where the target holds that user
under its id, and otherwise sends the same user under `same`, or none. Written
to any other field, a text that keeps the source's id for one, it goes as read.

A lookup a row may leave empty, at a record no read of the run took — the
original policy a policy names, the policy of another asset — is no cycle and
no failure: the row goes in with it empty, and the second pass owes it nothing.
The object's report says it, counting no row (`Written with the lookup empty:
the InsurancePolicy record it points at is not in the clone.`, per lookup and
object, with how many rows went so), so the results page, the audit trail and
the clone command count no failed row for it, and the run's status does not
change. A lookup at a record the run read and could not write — refused, held
back, or of an object whose read failed — is reported among the lookups set
once every record is in (`__pass2__` under `--json`), and counts as failed. Its report names that record and, when the run knows it, what
kept it out: `Lookup 'ContactId' left empty: the Contact it points at (source
003…) was not written by this run.`, then `Contact 003…:` and what the target
answered of it, as a row held back for that contact says it. Without a reason
it knows, it reads `Cycle FK 'ContactId' could not be resolved`.

## A record whose required parent was not read

A scoped read goes outwards from the root, an object at a time: a record read
after its parent's object was read can name, through a lookup it may not leave
empty, a record that read did not take. Run between two sandboxes, a clone of a
case read the case's two accounts, then the insurance policy the case names,
whose named insured — an account the policy cannot be written without — was
neither of them: the policy was refused (`REQUIRED_FIELD_MISSING`), and its
three coverages were held back behind it.

Once a node is read, the ids its rows hold in such lookups — the ones the write
order treats as required: a lookup naming one object, not nillable and
settable, or one `platform-required-fields.ts` lists — at records of an object
already read and not among its rows are read by id, one statement per object
(split as any scoped read is), before anything is written. The record is
written in its object's turn, ahead of the rows that need it, or linked to the
one the target holds, as any row of its object is; a person account goes
through the person-account handling as any account does (see "Person
accounts"). What is read under it follows the rule for rows read late: the
nodes read before under its object are read again under its rows, and what
that adds, three levels below it at most; neither the root's object nor the
catalog is read again so. What it cannot be written without is read in turn.
A dry run says it: `[dry-run] Account: 1 more record(s) would be inserted, which
the InsurancePolicy records read after it cannot be written without`.

Each record is asked once a run, and only for the rows that would otherwise be
refused: a clone whose records name none sends no request more. Not asked: a
record the target already holds for the run, one the platform writes itself,
one held back for an object the user excluded; nor a record of the root's
object, read by the root's id alone, of the catalog, read by what the records
name once they are all read, of an object mapped by name, of one that failed
or that the target cannot take. The cap on each object holds, and so does the
user's filter on it. An optional lookup at a record outside the clone stays as
it was: left empty, and said so (above).

## A record under the root whose other required parent is elsewhere

A record can hang under two parents at once, neither of which it can be written
without: a contact role, under a deal and a contact. Clone the deal, and its
roles are the records you asked for, whoever holds them. The roles under the
root record are all read, and a contact no read took — one of another account —
is read by its id, once every other record is, with nothing under it: not its
account, its cases, nor its other roles. The role is written on it. That
contact is a record the target did not have, written without its account: a
contact with no account is private, seen only by its owner and the
administrators. A dry run counts it: `[dry-run] Contact: 1 more record(s) would
be inserted, which the OpportunityContactRole records cannot be written without:
read by id, nothing read under them`.

Only the records under the root itself bring the parent they lack. One found
under another record of the clone — the role of the account's contact on
another account's deal — is left out: brought too, a contact would come with
every deal of every company it worked with. Nor does a relation of the account
bring a contact of another account: that contact would arrive without an
account of its own, and the platform takes no relation of such a contact. Nor
does a clone that starts from a product, a price or a price book, each under
every sale it was part of.

The run counts what it leaves out so, in the source and within the object's
filter, and says it among its notes, without changing its status: `2
OpportunityContactRole records under the records cloned were left out: each
names, in OpportunityId or ContactId, a record outside the clone, which it
cannot be written without. A clone that starts from those Opportunity or Contact
records brings them.` Past a few hundred records in scope, as an account's
contacts, the count takes several requests. When the source refuses one, or the
counts would take more than fifty requests for one object, the note says that
those records could not be counted, and that any of them was left out.

A filter on the object of that parent leaves out what the clone cannot write
without it. Cloned with a filter on Contact that keeps none of its contacts, an
account goes in without the relations it has with them: none is sent, a dry run
says the same, and the note ends on `The filter on Contact may be what keeps
those records out.` Under the root itself, a row that needs a record the filter
on another object keeps out is not sent either: it is held back, counted as
failed, and its object says why: `Project__c a01…: the filter on Project__c keeps
it out of the clone.` With `--expand-orphans`, the clone copies such a parent
whatever the filter says, and the rows that name it are written on it, but for
the relation of a contact whose own account is outside the clone: neither goes
in, and the results say why.

A lookup that can name a user as well as a record of the clone — the member of a
case team is a contact or a user — holds a record to the contacts of the clone
alone under `--owners me`, the default: a user cannot be written, and the note
says that `--owners same` brings those members. Under `--owners same` the
members who are users are read with the others, and each goes for the same user
of the target ([owners](forge-reference.md#whose-the-records-go-in-as)), or
for the one its user is mapped to where the target has nobody the same. SOQL
cannot tell a user by its Id, so the read then takes every member of the cases,
and the run keeps those who are users or contacts of the clone: a cap on the
records of each object counts them all.

## A record whose required parent is outside the graph

The parent can belong to an object no node holds: discovery walks nothing of an
object at the depth asked. Run between two sandboxes, a direct clone of a case
read the case's invoice junction, a child of the case whose master-detail names
an invoice; the invoice's object was in no node, and every junction was refused
(`REQUIRED_FIELD_MISSING: Required fields are missing: [Invoice__c]`). Walking
such a parent in discovery is no way out: it becomes a node like any other, and
a node is a scope for the children the graph already holds — they are read
under the rows of each parent the graph has. Tried, the graph grew to a hundred
objects, a product added brought every coverage of the products in the org, and
the clone wrote some thirty-four thousand records.

Such a parent is read as the catalog's are, for the rows that need it and never
as a scope. Once every node has been read, the catalog included, the ids the
rows hold in lookups they may not leave empty (as above) at an object no node
holds are read by id, one statement per object, split as any scoped read is;
and so are the records those cannot be written without in turn — of an object
no node holds, or of one of the graph whose reads did not take them — five
levels up at most. Read last, by those ids alone, such a record brings nothing
under it, nor its files, and the nodes of the graph read what they read without
it. Its object is written in a turn of its own, ahead of the rows that need it,
and each record is linked to the one the target holds, as any row is matched; a
record of an object of the graph goes in that object's turn. It goes on the
user's choices for its object — fields excluded or renamed, record types
mapped, picklist values checked, its emails and phone numbers neutralized,
anonymized — and its optional lookups are
never followed: one at a record outside the clone is left empty, and said so as
any row's is; one at a record the clone writes anyway is set, as an order's
price book, which its items cannot be written without.

A dry run counts such records among what it would insert, and says why:
`[dry-run] Invoice__c: 2 record(s) would be inserted, which the InvoiceLink__c
records cannot be written without: read by id, nothing read under them`. A real
run says it on the object's line — `Completed Invoice__c: 2 succeeded, 0
failed, 2 read by id for the InvoiceLink__c records that cannot be written
without them` — and `readByObject` counts them, so the results list the object
beside the graph's.

An object the target refuses inserts of, or does not have (its describe
answers `NOT_FOUND`, as for one the user the run writes as cannot see), is not
read: the rows that need one of its records are held back before anything is
written, counted as failed and said as the rows an exclusion holds back are —
`Not written: Invoice__c may not be left empty, and the target org takes no
insert of Invoice__c.` — and so are the rows that cannot be written without
those. A row whose object in the target does not carry the lookup at all goes
in without it, as before.

Not asked, besides what is not asked of an object of the graph (above): a
record of an object the user excluded, whose rows are held back for it; one of
an object no copy writes (`User`, `RecordType` and the rest of
`excludedObjects.ts`); one a row the run retries wrote needs. A run that keeps
the source's ids of the records it does not write (`referenceFallback:
'keep'`) reads none: those ids name the target's own records. Each record is
asked once a run, the cap on each object holds, and so does the user's filter
on it. The orphan-parent expansion (`expandOrphanParents`) copies, one by one,
what this leaves: a parent a lookup naming several objects names, and one past
the fifth level or the cap. It goes with a run read from records: a clone of
whole tables, or of the whole org, copies no missing parent, and the command
line, a template and an environment refuse the two together. The write gate
counts them with the rows in hand (`missingParents`), no more than the run
copies, and the summary names those it created by object
(`orphanParentsCopied`), counted in `successCount` and in no part of whether the
run ends `partial` or `failure`.

A parent brought along, read by id or copied one by one, goes in only for a
record that does: one whose records are all held back is held back with them
(`parentsForNobody.ts`), and the expansion copies none for a record already
held. A contact copied for the relation of an account it is not of goes in only
when its own account is known to come, as Salesforce refuses the relation of a
contact without one. What cannot be known in time, a refusal that comes once
the parent is written, is counted as the run ends (`parentsLeftAlone`): the
parents no record in the target needs, by object, with their ids.

## Person accounts

The platform writes a person account's contact (`Contact.IsPersonAccount`)
itself as it takes the account, and links the two by the account's
`PersonContactId`. The API takes an update of such a contact, never its insert
or its delete: "You can modify a person contact but you can't create or delete
a person contact … Instead, delete or modify the account" (SOAP API Developer
Guide, "Person Account Record Types"). In an org whose describes have person
accounts, the run writes the accounts before the contacts and never sends a
person account's contact the target writes one for. Once the accounts have had
their turn, it reads back the `PersonContactId` of every person account it has
in the target — written, linked to one the target already held, or written by
the run it retries — and maps the source contact onto the one the platform
wrote: what points at it (`Case.ContactId`, a contact role, a custom lookup) is
written against that one. The contact's own row is linked, counted with the
linked records, and never deleted on its own — it is deleted with its account:
`Completed Contact: 3 succeeded, 2 written by the platform with their person
account, 0 failed`. Of an account the run created, the result lists the contact
under `idRemapWithTheirRecord`, and a removal's confirmation counts it among
neither the records it deletes nor those it keeps. One whose account the run
did not write, or whose contact was not found in the target, is not sent
either, and is counted as failed with why. A dry run says them apart from the
rows it would insert.

A target that wrote no contact with the account sends the source's as a contact
of its own, its account's lookup set as any contact's is (the platform takes a
contact on a business account): one with person accounts that holds the
account as a business one — linked to, or written in its place — and one
without person accounts, which is never asked for a `PersonContactId` it does
not have. There, a person account goes in as a business account, by the name
the source computed for it (its record type maps by API name as any does, or is
excluded on the object to take the target's default), and a dry run counts its
contact among the rows it would insert. So does a person account whose record
type in the target is a business account's, in a target with person accounts:
the one the mapping gives it, or, when its `RecordTypeId` is not written, the
one the target gives the running user, which the describe's default does not
always name ([the rule](forge-reference.md#the-record-type-the-target-gives)),
read once a run from `RecordType.IsPersonType`.
Sent as a person account, without its name, the target refused it. It goes by
its name, without the fields only a person account holds ("If the
IsPersonAccount field has the value false, the following fields have a null
value and can't be modified": Object Reference, Account, IsPersonAccount
Fields) — its name parts, the `Person…` fields, the `__pc` ones — and its
contact as one of its own. A record type the mapping does not know, or record
types the run could not read, leave it a person account. A dry run counts its
contact among the rows it would insert when it reads the account first — a run
of whole tables, or one started from the account; one that reads the contact
first, its case before its account, says the platform would write it. The
object's line says it — `Completed Contact: 2 succeeded, 0 failed, 1 person
account's contact sent on their own: the target wrote none with their
account` — and a `scope` report of the object that counts no row says why:
only for the contacts its write sent, never for a node then held back whole.

A required parent copied from outside the graph goes in on the same rules: a
person account's contact is linked to the one the platform wrote with it, and
what points at it is written against that one; such a contact is copied on its
own only where the target wrote none with its account, and a person account
the target takes as a business one goes in as one. The user's choices for its
object hold too: a field excluded is left out, a renamed one goes under the
name the target has. Its owner is decided and counted as a row's is
([owners](forge-reference.md#whose-the-records-go-in-as)): the user the owner
mapping names, the same user or queue under `--owners same`, else the user the
run writes as. Its other lookups are left empty.

The platform deletes two more records with one the run created, which the run
links to and never writes: a contact's direct relation to its account — "To
remove a direct relationship between a contact and an account, change the
contact's primary account or delete the contact" (Salesforce Help,
"Considerations for Relating a Contact to Multiple Accounts") — and the task it
wrote with an email on no case: "Deleting an EmailMessage record automatically
deletes the associated Task" (Salesforce Help, knowledge article 000384885).
Of a contact or an email the run created, the result lists them under
`idRemapWithTheirRecord` too, and a removal's confirmation does not count them
among the records it keeps.

## Emails and who they are tied to

The platform writes the relations of an email (`EmailMessageRelation`) itself,
from its addresses, as the email goes in: one per address, tied to nobody. A
relation of the source that names a contact, a lead or a user by its
`RelationId` is sent once the email, and the contact or the lead, are in the
target: the one the platform wrote for the same address and the same place on
the email — from, to, copy, blind copy — takes it, and none is doubled. A
second contact, lead or user of the same address gets a relation of its own. One
that holds an address alone stays the platform's. The addresses of an email are
made unreachable, or anonymized, one by one, and that of a relation as the
email's own is.

An email holds its sender twice: Salesforce copies its `FromAddress` into
`ValidatedFromAddress`, a restricted picklist of the addresses a user may send
from, whether the list has it or not. No run sends that copy, which the target
writes itself with the email: sent beside another `FromAddress`, it has the
email refused, as no value of the list or, when the target's list has it, with
"An email can't have more than 1 sender". What the target holds there is what
the run wrote in `FromAddress`, so nothing of it is said left out.

What cannot be tied is counted on the object's line and in the results, with
what is missing, and no row fails for it. A relation whose contact, lead or user
has no match in the target is tied to nobody: the platform writes it from the
email's addresses. Take the contact or the lead into the run to have it tied.

None of the relations a run leaves to the platform is among the records it says
it will write: those of an address alone, and those of a contact, a lead or a
user the target will not hold, are out of its totals and said apart -- in the
dry run, its `--json`, the write gate and `--max-total`, the plan or the preview
in the panel, and the question before the run --, `not counted:
EmailMessageRelation, …`. So are a feed's tracked changes, which Salesforce
writes itself too. Whom a relation names is asked of the target first, a request
for 200 of them. A clone of the whole org counts its tables without reading
them: it leaves out the relations of an address alone, and says of the others
how many may not be sent, at most, their contact, lead or user being one it does
not copy. So does a Sync set to delta, or one that maps the fields of the
relations.

A relation whose address the target's email does not hold is not written, and
is not in the target: Salesforce takes no new address on an email already saved,
whatever its contact, lead or user has for `Email`, and refuses every relation of
a call for that one. It is looked for before the write and left out. The email
lacks the address for one of three reasons:

- the address was left out of the run: `FromAddress`, `ToAddress`, `CcAddress` or
  `BccAddress` of the email, or `RelationAddress` of the relation;
- the run's user may not read it in the source, or write it in the target;
- the target held the email before, with other addresses: a run that makes the
  addresses unreachable ties no email the target holds with the ones people read.

Put that right, delete that email from the target, then run again. A Sync set to
delta reads only what changed, so it reads neither the email nor its relations
again: have its next run read everything, with **Run full next time** on the
**Saved** tab, or with its mode set to full in its file. A dry run counts them as
the run does, a clone's, a Sync's, a Frozen load's or a replay's, by the
addresses the run would send with each email, without those it leaves out or may
not write; of an email the target holds already, it asks the target. The preview
of a Seed copy counts those of a list its emails go in without. An address of the email the
target does not show the run's user is not said to be missing: the relation is
sent, and Salesforce answers. A call it refuses for one address goes again in
halves, and the relation at fault fails alone.

A relation read without its own address, `RelationAddress` being left out of the
run or emptied by a dataset's rule, goes by the `Email` of the contact, the lead
or the user it names in the target: it is tied where the email holds that
address, and is not written where the email holds another, or where that record
has none.

A user, whom no run copies, is tied to the one the target holds under the same
id, as two sandboxes of one production do; a clone that keeps the owners
(`--owners same`) ties one the target holds under another id to its active user
of the same username, as its other lookups at a user. Autopilot, Seed's copy
from another org and a Sync tie the emails they write the same way, a user by
id alone; a load of a frozen dataset ties the contacts and leads the dataset
holds.

### The tasks of an email

Salesforce writes the tasks of an email too. As an email is tied to its
contacts, it deletes the task the email names (`ActivityId`) and writes one for
each of them. So whatever writes emails — a clone, Autopilot, a Sync, Seed's
copy from another org, the load of a frozen dataset, a checkpoint's rewind or
its replay — takes them in this order: the email without the task it names, its
relations, then the tasks. A task of the source is linked to the one Salesforce
wrote for the same contact on the same record, never sent beside it, and an
update gives it what the source's holds: its status, its subject, the comments
someone typed on it. That update starts the target's automation of tasks. A
task Salesforce wrote none for is written as any other, and an email of a case
that is tied to nobody still names its task.

- A field the target does not take is named with how many tasks went without
  it, and why: `2 linked without Priority: …`.
- Those tasks are counted as linked and as written by the platform, not as
  records the run created. The verification counts them with the run's own.
- Deleting what the run created deletes each of them by its own Id, before its
  email. Salesforce says it deletes the task an email names with the email, and
  nothing of the tasks of its other contacts. One the org had already deleted
  is counted as already gone. Where someone changed the task an email names
  since the run, both stay, unless you include what changed.
- Salesforce writes a task for every contact an email is tied to. Where the
  source holds none for one of them, the target has a task more than the
  source, as Salesforce wrote it. The run holds no Id for it, so the list of
  what a removal deletes does not count it; **Sweep first** finds it.
- When the target refuses to tie an email of a case, or does not let the run
  write its addresses, the email stays without the task it names, and the run
  says so: only the creation of an email names one. The task itself is written.
  An email the run copies without the addresses of its contacts, left out of it,
  is tied to nobody, and names its task — unless a user the target holds sent
  it: it is tied to that user, and may stay without the task, which the run
  says.

#### Emails tied later

An email an earlier run copied may be tied by a later one: a **Retry** once the
target takes its relations, or the next full run of a saved Sync, whose first
one the target refused them, or left them to Salesforce as SandForge 1.95 did.
Its tasks are in the target already. Salesforce deletes the one the email
names all the same, with what was typed on it since, and writes one for each
contact.

So the run reads the task each of these emails names before it ties them, then
puts their tasks right:

- the task Salesforce wrote for the same contact is given what the deleted one
  held in the target, not what the source holds. When it wrote none for that
  contact, the task is made again;
- where a contact has their task already, the one Salesforce has just written
  is deleted: never the older one, which someone may have typed on;
- a task neither given back nor deleted is named with its Id and the reason,
  and the run is partial.

A file attached to the task Salesforce deleted stays with it in the recycle
bin. Deleting what a Sync created brings that task back, and deletes the one
that stood in its place.

### The posts of a feed

Where an org follows its cases, Salesforce posts to the feed of each by itself:
its creation (`CreateRecordEvent`) as it takes the case, and one post for each
email (`EmailMessageEvent`) as it takes the email. It documents the same for a
comment (`CaseCommentPost`), a task or an event (`ActivityEvent`) and an
article attached (`AttachArticleEvent`). A copy that sent the source's posts
beside those held each entry twice, once with the source's date and once at
the hour of the run.

So whatever copies `FeedItem` — a clone, Autopilot, a Sync, Seed's copy from
another org, the load of a frozen dataset, the replay of a checkpoint — writes
the feed after those records, looks up the posts Salesforce wrote under the same
records, and links each post of the source to the one that tells of the same
record: the post of an email to the post of the copy of that email. It does not
send it, and the comments people left on it hang from there. Any other post is
sent, and so are a creation someone wrote words in and the post of an email the
run did not write.

No column of a feed item is known to name the email it tells of, so both orgs
are read for it: the posts under the record, and its emails, comments,
activities or articles. Salesforce writes each post as it takes the record, in
the same second or the next: a post is told by its date and, among those of one
moment, by its order, where there are as many posts as records. In whatever
order the run wrote its emails, one refused at first and sent again last, each
comment stays with its email.

- They are counted as linked and as written by the platform with the record or
  the email they tell of, not as records the run created. A removal deletes
  them with that record.
- They keep the date of the run: Salesforce wrote them then, and no update
  changes it.
- An org that follows its cases in no feed posts nothing. There the source's
  posts are sent, as before.
- Where the target will not say which posts it holds, the source's are sent as
  read, and the run says how many may stand beside Salesforce's, and why.
- Where a post, or a record, of one moment is missing from either org, nothing
  says which of the others tells of what. None of them is linked: each goes as
  read, with the comments left on it, never under a post chosen by its rank, and
  the run says how many went so and may stand beside Salesforce's.
- A frozen dataset keeps, on each of these posts, the record it tells of
  (`tellsOf`), as its dates and its ids are not kept. One extracted before
  1.96.0 does not say it: its load links a post only where one email, one
  comment, one activity or one article stands under the record with one post of
  its kind, and sends the others as read. Extract it again for the rest.
- A dry run or a simulation writes nothing, so nothing is posted: it counts
  them as to be written, and says up to how many of them a run links instead.
- A rehearsal takes the target to post as an org that follows its cases does,
  unless its describe says it follows them in no feed: it counts these posts as
  linked, and sends none for the target to judge.
- Where the source does not hold a post Salesforce writes for a record of the
  run, the target has that one more. Nothing keeps Salesforce from writing it.

## Events, the users they invite, and series

Salesforce keeps an event in the calendar of its owner, and a copy of it in the
calendar of each user it invites (`IsChild`). It makes those copies itself, from
the relations of the event (`EventRelation`), and no insert can. So whatever
copies events — a clone, Autopilot, a Sync, Seed's copy from another org, the
extraction of a frozen dataset and its load, a checkpoint's rewind — writes the
event once, and leaves its copies out. Sent, each went in as an event of its own:
a meeting with two users invited made three events. How many were left out is
said before the write and at the end.

The target then holds a copy for each user the run invites there, and none for
the others. The line says which: `the platform makes one for each user invited in
the target`, or `the run invites no user in the target`, with why and what
invites them:

- **A clone of records** (`--record`, `--query`) invites the users of the source
  under `--owners same` alone, as it brings the members of a case team who are
  users: each goes for the same user of the target, or for the one its user is
  mapped to ([owners](forge-reference.md#whose-the-records-go-in-as)). The
  relation of a user the target has nobody for is held back, with why, and
  Salesforce makes no copy for that user. By default the records go to the user
  the run writes as, and nobody is invited.
- **A clone of whole tables** carries the ids it reads, a user's among them. It
  invites them when it takes `EventRelation`.
- **A Sync, and Seed's copy from another org**, invite them when `EventRelation`
  is one of their objects.
- **Autopilot and a frozen dataset** copy no user, and invite none. Autopilot
  leaves out the relation of an event to a user, and counts it. Invite them in
  the target, or clone the events with `--owners same`.

A series made in Salesforce Classic, of events or of tasks, is a row of its own
(`IsRecurrence`) beside a row for each occurrence. The occurrences are written,
each as an event or a task of its own, with its date and its status. The row of
the series is left out, with the relations that name it: from it, Salesforce
would make every occurrence a second time. An event of a series made in
Lightning Experience holds the pattern itself (`Recurrence2PatternText`), from
which Salesforce would make a whole series for each event, so it goes without
it. The target then holds every occurrence and no series: a change made there to
one changes no other. For a series there, make it in the target.

Nothing in the id of a copy says it is one, so a clone can be started from it.
Started from a copy (`--record`, or a `--query` that chooses it), a clone does
not write it. It names it in the dry run and at the end, and says to start from
the event itself: the row of the same subject and start with `IsChild = false`.
Of the row of a series, it says to start from its occurrences: the rows whose
`RecurrenceActivityId` names it. When every record asked for is one of these,
the clone is refused before it writes anything (`NO_ROOTS`), a dry run too. In a
query on `Event`, `IsChild = false AND IsRecurrence = false` chooses neither.

Deleting what a run created deletes the event, and Salesforce deletes its copies
with it. A run of SandForge 1.95 or before wrote the copies as events of their
own, and its removal deletes them as it does any record it created: delete what
it created, then run it again.

## Error structure

`ForgeExecutionResult.errors: ForgeExecutionError[]` is populated whenever any
record or object failed. An object the clone holds no record of — no record
read points at it or sits above it, or the target refuses it and there is none
to write — is counted among the skipped objects, not among the errors.

An object skipped because an object its rows cannot be written without failed
in this run with none of its records in the target is counted among the skipped
objects and named among the errors,
its `scope` report flagged `skipped` and naming the objects it could not do
without. The rows the run had read of it — a record-scoped run reads every
object before it writes one — are counted as failed, in the report and in the
run's `failedCount`, as the rows held back one by one for want of their parent
are; its line says how many (`Skipped QuoteLineItem (parent failed): 1
failed`), and counts with them the rows an exclusion held back as they were
read, as its audit entry does (`2 failed, 1 of them held back for want of …,
excluded from this run`). Skipped before its read, as a run of whole tables
skips it, it counts none: the run never learned how many rows it held. An
object the target takes no insert of, whose records the clone holds, is flagged
the same way and counts none either, one row having been read to know; so is an
object the target does not have, which is not read at all, when the source
holds records of it under what the run read, or would not count them
(`Skipped X (not in the target org)`, its message saying how many it counted),
the run ending partial or failed as for any object skipped whole. One the
source holds none of there is only skipped (`Skipped X (not in the target org;
the source holds none of its records under what the run read)`), and the run
lost nothing of it. The run's audit entry names such an object either way, marked skipped —
`counted`, or `uncounted` when the run never learned its rows — and the Audit
Trail page says it was skipped, and that its record count is unknown when it
is. An object read with no row left to write lost nothing, and is only skipped.
Shape:

```ts
interface ForgeExecutionError {
  objectApiName: string;
  stage: 'query' | 'insert' | 'scope';
  failedCount: number;
  attemptedCount: number;
  samples: Array<{
    recordSummary: string; // first ~4 fields key=value
    messages: string[]; // STATUS_CODE: message [Field, …]
  }>;
  skipped?: boolean; // the object was skipped whole
}
```

A message the target gave names the fields its error named, after the code and
the message, unless the message already lists them so: a restricted picklist's
refusal names the value and not the field, and reads
`INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist
field: Gold [Rating__c]`. What reads the code still reads it first.

A row a validation rule of the target refuses (`FIELD_CUSTOM_VALIDATION_EXCEPTION`)
on fields it names, a restricted picklist refuses for a value the check above
let through (`INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST`, naming the field), the
lookup filter of a lookup refuses for the record it names
(`FIELD_FILTER_VALIDATION_EXCEPTION`), or the target refuses for an email
address it does not take for one (`INVALID_EMAIL_ADDRESS`, a person account's
named as its contact's), is sent again without them, once the
object's calls are through: rows of several calls go together, as many to a
call as the first write sent, through the same insert or upsert and after the
same cancel checkpoint, and each call counts among the run's. Only a refusal
whose every error is one of the four, each naming a field the row gives a
value to — other than the external id an upsert matches on — is retried, and
one that holds several leaves out every field they name. A lookup a filter
refused is left out only when the target's describe lets it be empty: one the
target requires, left out, would have the row refused for want of it
(`REQUIRED_FIELD_MISSING`), and a describe that cannot be read leaves none
out. An error that names no field, or only fields the row leaves empty, or an
error of another kind beside them, leaves the row failed as it was, but for a
validation rule's error on a row the run wrote an unreachable address or
number in ([above](#a-validation-rule-that-names-no-field)); a validation
rule's error on no field — the rule, or a trigger with its code, put it on the
record — says so in the row's sample. A row taken that time
counts as written and its children find it; the object's line says which
field it went without, what refused it and why (`Completed Contact: 1
succeeded, 0 failed, 1 written without Phone: a validation rule of the target
refused it, FIELD_CUSTOM_VALIDATION_EXCEPTION: …`, `…, 2 written without
Rating__c: a restricted picklist of the target refused its value,
INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: bad value for restricted picklist
field: Yes`, or `…, 1 written without Preferred_Account__c: a lookup filter of
the target refused the record it names, FIELD_FILTER_VALIDATION_EXCEPTION: …`),
the result lists it per object and field under `writtenWithoutFields`, each
field with what refused it in `refusedBy` (`validation-rule`,
`restricted-picklist`, `lookup-filter`, `inactive-owner` or `invalid-email`,
whose words say `<value>` for the address; a run recorded before a picklist's
refusal was written again has none, and was a rule's), and the audit entry
counts the rows so written, never their values. A row refused again on fields
the refusals before did not name — a second rule speaking once the first is
out of the way, a list once the address is — goes again without them too, in a
round of its own. Each kind of refusal has its own rounds, whichever comes
first: three at most for the rules, three for the lookup filters, and twenty
each for the restricted picklists and the addresses, of which the target names
one at a time. Refused otherwise, or past those, it fails with the last
refusal, its sample saying what each before was. A row then refused for want of
a picklist it went without (`REQUIRED_FIELD_MISSING`), which the target requires
of a row it creates, goes once more with the first value its record type takes
there: the target is asked for it then, once a run for each record type, the one
it gives a row that names none included, and the first value of the field's list
stands in when it does not answer, or when the object has no record types. The
result names it (`replacedWith` in the field's entry, `firstOf` saying which of
the two it is, and `written with "Low", the first value its record type takes`
on the command line); refused with that one too, the row fails. A cancel before
such a call, or a call that throws — of the first write or of these — leaves the
rows it would have sent failed with their last refusal, saying why they were not
written again.

A call is sent again only when the target cannot have written any of its rows.
One that never reached it — no connection (`ECONNREFUSED`), one lost before the
call was sent, no address for its host (`ENOTFOUND`, `EAI_AGAIN`), the edge
answering for the org that it is unavailable (503) or asked too soon (429), in
the panel a session that ended or that a proxy or the network kept from being
checked before the call — goes again after a wait of 1 to 2 seconds, doubled
each time, half of it left to chance, three times at most, each after the
cancel checkpoint, and the run says it waits (`[waiting] …`).
So do the calls after the inserts: the updates of the second pass, the
statuses given back, the files, the articles published. Past that, the rows of
the call are failed, not written, and the run stops there, as it does at a call
refused for a session that expired: nothing after it could be written either.
What it wrote is kept, and a resume writes the rest once the target answers
again.
A row refused for a record the target could not lock (`UNABLE_TO_LOCK_ROW`)
was not written either, a call committing each of its rows on its own: it goes
again on the same waits, alone, three times at most, before the object's next
call. The object's line and the result (`sentAgainForALock`, the updates of the
second pass and the statuses given back counted apart) say how many rows went
again, how many times at most, and how many the target then took. A trigger of the target whose own update met such a lock refuses the row
under the trigger's code, the lock in its message
(`CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY … first error: UNABLE_TO_LOCK_ROW`): the
trigger threw, so none of the rows it ran for was written, and the row goes
again the same way; so does a record a removal of the run's records deletes,
unless someone changed it since: the lock was often their save.
A call whose answer never came back — a timeout, a connection reset once
the request was out, the edge saying the org failed it (502, 504) — may have
written any of its rows. An update leaves a record as one sent once does: it
goes again on the waits above, after a look at the records it writes over. One
the target holds as it was sent is taken for written; one someone changed
meanwhile is left as it is, refused under `CHANGED_SINCE_SENT`, or under
`MAY_BE_WRITTEN_THEN_CHANGED` when the target may have taken what the clone
sent before that change; the others go.
A lookup still empty of a record the clone created goes too, whatever else of
the record changed, unless another record of the call holds what it was sent:
the target had taken the call, and the lookup was emptied since.
What the updates of the second pass could not set, the network gone for longer
or a record locked through every send, is owed: the journal keeps it, the
errors name its records and its field, and a resume or **Retry** sets it,
unless it holds a value by then. At an insert the object stops there, as at any
call that throws, and the call is never sent again, since the rows the target
wrote would be written twice. Its sample comes first among the object's and says the target
may hold any of those rows and which is unknown; they are counted failed, and
are not among the records the run created. The run's journal is kept for them,
and Retry, like the removal of the run, looks for them in the target first, as
a resume does: a row it finds is the run's, linked to and not written again; a
row that is not there is written; before it writes one it cannot tell, it says
how many the target may then hold twice, and asks. A target that cannot be
read refuses the retry, which works again once the org is reconnected. A call
the target refuses whole because it has given the API requests of its 24 hours
(`REQUEST_LIMIT_EXCEEDED`) stops the whole run there, as a session that expired
does: nothing after it is sent, what the run wrote is kept, and it is taken up
where it stopped (**Resume**, or `--resume`) once the target gives requests
again. One refused for too many requests at once, which carries the same code,
stops its object alone, without a retry, and its sample says so: the next call
may well pass. One refused for anything else stops its object as before, its
rows not written.

A picklist value the target refused under a record type is kept for the run:
a later row of the same object holding that value under that record type is
sent without it from its first call, and counted under `writtenWithoutFields`
with the refusal, as the rows refused for it were. An API write has its
restricted picklists checked before any trigger or rule runs, so the value
would have been refused again: the row ends as it would have, one refusal
sooner, and keeps its three rounds for anything else the target refuses it
on; a sample of such a row that fails says why it went without the value.
The value is what is kept, not the field: a record type that takes some of a
field's values refuses only the others. Nothing is kept of a row that names no
record type — an upsert that matches a record leaves it the one it has — nor of
a field the target's describe does not list, or makes depend on another, whose
value the refusal may hang on too.

A required parent copied from outside the graph is written again on the same
rule — in the other forms of its addresses and numbers first, then, once,
without the fields a validation rule or a restricted picklist
refused, or an owner the target holds inactive that you did not map, never
without a lookup a filter refused — and counted under its object
in `writtenWithoutFields`; it goes in an insert of its own, and neither reads
nor adds to the values kept for the run. Refused, it is reported by its object
(`Contact, brought along as a missing parent`; `__expandOrphanParents__` under
`--json`) with what the target answered, and with its first refusal when it was
sent again.

A row that needs a record the target refused is held back with it, whether the
target refused every record of that object or one of them: a price under a
refused product, the relation of a refused contact with an account. It is not
sent, so no message blames the lookup it would have gone without. Its report, of
the `scope` stage, says which lookup may not be left empty, and then, three to a
report, each record it needed with what the target answered of it
(`Product2 01t…: FIELD_CUSTOM_VALIDATION_EXCEPTION: …`). What hangs from the row
is held back in turn, with the same refusal at the end of its line. A row goes
as before when that lookup may be left empty in the target, when an upsert may
find it there already, and, for a line whose price was refused, when its product
is in the target, which may hold a price for it.

The rows held back before the write are counted with the rows the target
refused on the object's line, as the run's totals and its audit entry count
them, and the line says how many of them each reason held back: a feed item
whose parent, one of several objects its lookup can name, was not written —
`Completed FeedItem: 1 succeeded, 2 failed, 2 of them held back for want of
their parent` — and a record that cannot be written without one of an object
excluded by name, said once, on the line that ends the object —
`Completed OpportunityLineItem: 2 succeeded, 2 failed, 2 of them held back for
want of ProductSellingModelOption, excluded from this run`. So do the lines of
a write that mostly failed (`4/5 FeedItem records failed (>50%), 2 of them
held back for want of their parent — the records that cannot be written
without one of those not written are held back`: what hangs from it is judged
row by row, and a row whose parent went in is written) or failed whole (`Failed all FeedItem
records: 3 failed, 2 of them held back for want of their parent`). A line that
counts no failure of the object — a dry run's, or that of an email object whose
other emails the run never sent — says them failed on their own: `[dry-run]
OpportunityLineItem: 2 fewer would be inserted, 2 failed, held back for want of
ProductSellingModelOption, excluded from this run`.

An object held back whole — for a record type the running user cannot use in
the target, for want of the parents its rows point at, or because every row
needs an object excluded by name — says how many of its rows failed before it
says why, each reason counting only its own rows: `Held back Quote, nothing
written, 26 failed: 4 Quote records use record type …`. The line ends the
object, so the rows an exclusion held back as they were read are counted there
too, and said as the line of a write says them (`, 2 of them held back for want
of …, excluded from this run`).

The wizard webview consumes this via `forge:execute:response` and renders a
grouped error panel (see `ForgeResults.tsx`).

## Recipe

`packages/extension/tools/recipe-forge-grappe.ts` replays the production
pipeline against real orgs (sf CLI tokens). Configure `SCENARIO`:

```ts
const SCENARIO = {
  sourceAlias: 'SOURCE-UAT',
  targetAlias: 'TARGET-DEV',
  recordId: '500XX00000000001AAA',
  depth: 'custom',
  customDepth: 5,
  anonymizePII: true,
  skipEmpty: true,
  apiVersion: '66.0',
  dryRun: true, // flip to false to actually write to the target
  maxRecordsPerObject: 5,
};
```

Run with:

```bash
pnpm -C packages/extension exec tsx tools/recipe-forge-grappe.ts
```

## Known limitations

- **Large scopes are read in several queries**: a scoped query travels in
  the request URI, which holds roughly 500 quoted IDs. When an object's
  scope is larger — 1 300 Contacts under one Account, or one parent list
  repeated across several FK fields — `ScopedSoqlBuilder` splits the IDs
  over as many statements as needed (each kept under the URI budget, at
  most 500 IDs apiece) and the executor merges the rows, keeping one per
  `Id`. `maxRecordsPerObject` still caps the merged total. An object whose
  field list alone would fill the URI — hundreds of fields, as an Account
  can have — is read in column groups: each statement names the `Id` and a
  group of fields that fits, the first with the scope's WHERE and the others
  by the IDs it returned, merged by `Id`, so every field is read and written
  whatever the object's width. Every group names the record's
  `SystemModstamp` when the object has one: a record saved in the source
  between two groups is read again, and one deleted between them is left
  out, so no row copied holds the values of two saves.
- **Excluded objects**: discovery and orphan-parent expansion share one
  list (`excludedObjects.ts`) — system and hub objects such as `User`,
  `RecordType`, `Queue`, job and log tables (`AsyncApexJob`, `CronTrigger`,
  `LoginHistory`), history / feed / share / change-event variants, and
  every Vlocity package object (`vlocity_*` namespaces). Files are never
  nodes either: `Attachment`, `ContentVersion`, `Document`,
  `ContentDocument` and `ContentDocumentLink` are left out, and the `files`
  option copies files in a stage of its own.
- **FLS profile awareness**: `Asset.RecordType ID not valid for the user`
  errors come from the running user's profile lacking access. The cloner
  reports them; resolution is org-side (assign permission set).
- **A node read before a parent whose turn comes after its own**: in a cycle
  the order of the first pass is the graph's, and a node whose turn comes
  first is read under the parents in scope then; the parent, read at its own
  turn, does not have it read again under its rows unless it waited for that
  turn. A product's clone read a feed item on an opportunity so — a tracked
  change, which the platform writes itself; a post would be left out the same
  way. Read again under every such parent, the reference clones sent up to a
  sixth more requests and brought no row, so they are not. The other way
  round, a record read after its parent's object can name a record that read
  did not take: it is read by id when the row cannot be written without it
  (see "A record whose required parent was not read"), but for a record of
  the root's object, which stays the root alone — the row is refused for want
  of it, as before. Through a lookup the row may leave empty, it is not read:
  the row goes in with the lookup empty, and the object's report says so.
- **Rows followed down three levels**: the rows a parent read late brings are
  read again under by the nodes read before, and what that adds, three levels
  below the parent at most. Past that, the rows are as the order of the reads
  left them.
- **Parents outside the graph, five levels up**: a record read by id for the
  rows that cannot be written without it brings what it cannot be written
  without, five levels up at most — a chain of master-detail lookups is three
  deep. A record past the fifth goes to the target without its parent, which
  refuses it. Such a record brings nothing under it: its other children — the
  junction rows of another case, an invoice's lines — stay out of the clone.
- **A record no query finds when a removal begins** is never sent. It counts
  as already gone when the org's recycle bin holds it (`queryAll`, `IsDeleted
  = true`); one found neither there nor in the org counts as not visible to
  the user the removal runs as (`notVisible`), never as deleted, and the run
  stays offered for it. No read tells such a record out of the session's
  sight from one deleted for good: the org keeps no deleted price book entry
  or task relation in its recycle bin, and a record emptied from the bin, or
  past the fifteen days it keeps one, is not there either. Those count as not
  visible too, and a removal of what is left keeps offering them.
- **A person account whose record type the target does not tell**: one whose
  record type the mapping does not know, or in a target whose record types the
  run could not read, goes in as a person account, without its computed name:
  a business record type there refuses it.
