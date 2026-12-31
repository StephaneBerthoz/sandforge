import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';
import { runLineKeys, runOperationKeys, runOperationWords } from '@sandforge/shared';
import { keyOfPart, NOTES_WRITTEN } from '../../test/runLineNotes.js';

const SRC = path.join(__dirname, '..', '..');
const HANDLERS = 'bridge/handlers';
const FORGE = 'modules/forge';
const STAGES = 'modules/forge/stages';
const FROZEN = 'modules/frozendataset';
const LOADER = `${FROZEN}/FrozenDatasetLoader.ts`;
const VERIFIER = `${FROZEN}/PostLoadVerifier.ts`;
const SINCE = `${FROZEN}/datasetSince.ts`;
const TAKE = 'modules/checkpoint/takeCheckpoint.ts';
const REWIND = 'modules/checkpoint/rewindOrg.ts';
const UNDO = 'modules/checkpoint/undoCheckpoint.ts';

/** Where a line is written, the part of it the source holds, the line, and what the panel calls it. */
type Line = readonly [file: string, written: string, text: string, key: string];

const RUNS: readonly Line[] = [
  [
    `${HANDLERS}/SeedOpsHandler.ts`,
    '`Seed of the scenario ${',
    'Seed of the scenario Service desk',
    'seed.scenario',
  ],
  [`${HANDLERS}/SeedOpsHandler.ts`, "'Seed data generation'", 'Seed data generation', 'seed.run'],
  [
    `${HANDLERS}/SeedOpsHandler.ts`,
    '`Pipeline seed of ${',
    'Pipeline seed of Sales data',
    'seed.pipeline',
  ],
  [
    `${HANDLERS}/SeedRemovalHandler.ts`,
    'record(s) a Seed run created`',
    'Deleting 4 record(s) a Seed run created',
    'seed.removal',
  ],
  [`${HANDLERS}/SeedCloneHandler.ts`, '`Clone ${', 'Clone 3 object(s)', 'clone.run'],
  [
    `${HANDLERS}/SeedCsvHandler.ts`,
    '`CSV import ${',
    'CSV import 12 record(s) into Contact',
    'csv.run',
  ],
  [`${HANDLERS}/AutopilotHandler.ts`, "'Autopilot run'", 'Autopilot run', 'autopilot.run'],
  [
    `${HANDLERS}/FrozenDatasetHandler.ts`,
    "'Coverage-matrix selection'",
    'Coverage-matrix selection',
    'frozen.selection',
  ],
  [
    `${HANDLERS}/FrozenDatasetHandler.ts`,
    "`Replaying checkpoint '${",
    "Replaying checkpoint 'Before the demo'",
    'frozen.replay',
  ],
  [
    `${HANDLERS}/FrozenDatasetHandler.ts`,
    "'Pilot load (one root folder)'",
    'Pilot load (one root folder)',
    'frozen.pilot',
  ],
  [
    `${HANDLERS}/FrozenDatasetHandler.ts`,
    "'Loading frozen dataset'",
    'Loading frozen dataset',
    'frozen.load',
  ],
  [
    `${HANDLERS}/FrozenDatasetHandler.ts`,
    'record(s) a Frozen load created`',
    'Deleting 9 record(s) a Frozen load created',
    'frozen.removal',
  ],
  [
    `${HANDLERS}/FrozenDatasetHandler.ts`,
    `"Deleting what the target's automation made for a Frozen load"`,
    "Deleting what the target's automation made for a Frozen load",
    'frozen.sweep',
  ],
  [
    `${HANDLERS}/ForgeHandler.ts`,
    "'Simulating forge operation'",
    'Simulating forge operation',
    'forge.simulation',
  ],
  [
    `${HANDLERS}/ForgeHandler.ts`,
    "'Executing forge operation'",
    'Executing forge operation',
    'forge.run',
  ],
  [
    `${HANDLERS}/ForgeHandler.ts`,
    "'Rehearsing a forge run'",
    'Rehearsing a forge run',
    'forge.rehearsal',
  ],
  [
    `${FORGE}/relationsOfRemoval.ts`,
    'record(s) a Forge run created`',
    'Deleting 7 record(s) a Forge run created',
    'forge.removal',
  ],
  [
    `${FORGE}/relationsOfRemoval.ts`,
    "'Deleting the duplicate record sets a Forge run’s records went in'",
    'Deleting the duplicate record sets a Forge run’s records went in',
    'forge.sets',
  ],
  [
    `${FORGE}/relationsOfRemoval.ts`,
    '`Emptying again what a Forge run filled of ${',
    'Emptying again what a Forge run filled of 3 relation(s)',
    'forge.emptying',
  ],
  [
    `${FORGE}/relationsOfRemoval.ts`,
    "'Deleting what the target’s automation created during a Forge run'",
    'Deleting what the target’s automation created during a Forge run',
    'forge.sweep',
  ],
  [
    `${HANDLERS}/CheckpointHandler.ts`,
    '`Checkpoint first: taking a checkpoint of ${',
    'Checkpoint first: taking a checkpoint of UAT before the run',
    'checkpoint.first',
  ],
  [
    `${HANDLERS}/CheckpointHandler.ts`,
    "': taking a checkpoint of ${",
    "Pipeline 'Nightly': taking a checkpoint of UAT",
    'checkpoint.pipeline',
  ],
  [
    `${HANDLERS}/CheckpointHandler.ts`,
    "`Pipeline '${origin.pipeline}': rewinding ${",
    "Pipeline 'Nightly': rewinding UAT to 'Before the demo'",
    'checkpoint.pipelineRewind',
  ],
  [
    `${HANDLERS}/CheckpointHandler.ts`,
    '`Taking a checkpoint of ${',
    'Taking a checkpoint of UAT',
    'checkpoint.take',
  ],
  [
    `${HANDLERS}/CheckpointHandler.ts`,
    '`Undoing the rewind of ${',
    "Undoing the rewind of UAT to 'Before the demo'",
    'checkpoint.undo',
  ],
  [
    `${HANDLERS}/CheckpointHandler.ts`,
    '`Rewinding ${',
    "Rewinding UAT to 'Before the demo'",
    'checkpoint.rewind',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    'object(s) in slices`',
    'Backup 1 object(s) in slices',
    'dataops.backupInSlices',
  ],
  [`${HANDLERS}/DataOpsHandler.ts`, '`Backup ${', 'Backup 2 object(s)', 'dataops.backup'],
  [`${HANDLERS}/DataOpsHandler.ts`, '`Rollback ${', 'Rollback 2 object(s)', 'dataops.restore'],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    '`Anonymizing with ${',
    'Anonymizing with Contacts and leads',
    'dataops.masking',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    '`Pipeline anonymization with ${',
    'Pipeline anonymization with Contacts and leads',
    'dataops.pipelineMasking',
  ],
  [
    `${HANDLERS}/DataOpsCleanupHandler.ts`,
    '`Delete ${ids.length} ${object.name} record(s): ${',
    'Delete 5 Lead record(s): stale-leads',
    'dataops.cleanup',
  ],
  [
    `${HANDLERS}/DataOpsComplianceHandler.ts`,
    'record(s) of a subject request`',
    'Erase 6 record(s) of a subject request',
    'dataops.erasure',
  ],
  [
    `${HANDLERS}/DataOpsEmptyHandler.ts`,
    '`Undoing the emptying ${',
    'Undoing the emptying empty-1',
    'dataops.emptyingUndo',
  ],
  [
    `${HANDLERS}/DataOpsEmptyHandler.ts`,
    '`Taking up the emptying ${',
    'Taking up the emptying empty-1',
    'dataops.emptyingResumed',
  ],
  [
    `${HANDLERS}/DataOpsEmptyHandler.ts`,
    '`Emptying ${',
    'Emptying 3 object(s) of UAT',
    'dataops.emptying',
  ],
  [
    `${HANDLERS}/AutomationHandler.ts`,
    "'Pipeline simulation'",
    'Pipeline simulation: Nightly',
    'automation.simulation',
  ],
  [`${HANDLERS}/AutomationHandler.ts`, "'Pipeline'", 'Pipeline: Nightly', 'automation.run'],
];

const PIPELINE_STEP = '`Step: ${stepData.stepResult.stepName} (${stepData.stepResult.status})`';
const RESTORED = '`Restored ${safeObj}${obj.slice ? ` slice ${obj.slice.index}` : ';
const MASKED = "`Anonymized ${objectName}${sliceStep ? ` ${sliceStep}` : ''} `";

const STEPS: readonly Line[] = [
  ...(['completed', 'failed', 'skipped', 'stopped'] as const).map((status): Line => [
    `${HANDLERS}/AutomationHandler.ts`,
    PIPELINE_STEP,
    `Step: Mask the contacts (${status})`,
    `automation.step.${status}`,
  ]),
  [
    `${HANDLERS}/guardedRemoval.ts`,
    '`${objectApiName}: ${counts.done} done, ${counts.failed} refused`',
    'Lead: 4 done, 1 refused',
    'dataops.step.removed',
  ],
  [
    'modules/dataops/empty/emptyRun.ts',
    'of about ${',
    'Order: 1,200 of about 10,212 settled',
    'dataops.step.settled',
  ],
  [
    'modules/dataops/empty/emptyUndo.ts',
    'brought back`',
    'Order: 1,200 brought back',
    'dataops.step.broughtBack',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    '`Reading ${objectApiName} (${',
    'Reading Contact (200 of 831 records)',
    'dataops.step.read',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    '`Exported ${objectApiName} (${',
    'Exported Contact (831 records)',
    'dataops.step.kept',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    '`Backing up ${safeObj} ${named}`',
    'Backing up Contact slice 2 of about 4',
    'dataops.step.backingUpSlice',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    '`Backed up ${entry.objectApiName} slice ${index} (${',
    'Backed up Contact slice 2 (1000 records)',
    'dataops.step.keptSlice',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    RESTORED,
    'Restored Contact slice 2 (900/1000)',
    'dataops.step.restoredSlice',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    RESTORED,
    'Restored Contact (10/12, 1 unchanged, 1 from the recycle bin)',
    'dataops.step.restored',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    MASKED,
    'Anonymized Contact slice 2 of about 4 (412/1000)',
    'dataops.step.maskedSlice',
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    MASKED,
    'Anonymized Contact slice 2 (412/1000)',
    'dataops.step.maskedSliceAlone',
  ],
  [`${HANDLERS}/DataOpsHandler.ts`, MASKED, 'Anonymized Lead (401/831)', 'dataops.step.masked'],

  [
    TAKE,
    '`Checking what changed in ${',
    'Checking what changed in UAT while it was read',
    'checkpoint.step.changed',
  ],
  [TAKE, '`Checking ${', 'Checking UAT', 'checkpoint.step.checking'],
  [TAKE, '`Reading the objects of ${', 'Reading the objects of UAT', 'checkpoint.step.objects'],
  [
    TAKE,
    '`Counting the records of ${',
    'Counting the records of 214 objects',
    'checkpoint.step.counting',
  ],
  [
    TAKE,
    "'Reading the recycle bin as it was at the checkpoint'",
    'Reading the recycle bin as it was at the checkpoint',
    'checkpoint.step.bin',
  ],
  [
    TAKE,
    '`Reading the record types, users and queues ${',
    'Reading the record types, users and queues UAT names',
    'checkpoint.step.names',
  ],
  [TAKE, "'Reading the time on the org'", 'Reading the time on the org', 'checkpoint.step.time'],
  [
    TAKE,
    "'Reading the links of files to the records read'",
    'Reading the links of files to the records read',
    'checkpoint.step.links',
  ],
  [TAKE, "'Indexing the snapshot'", 'Indexing the snapshot', 'checkpoint.step.indexing'],
  [TAKE, '`Indexed ${', 'Indexed Contact', 'checkpoint.step.indexed'],
  [
    TAKE,
    "`Checkpoint '${checkpoint.name}' taken`",
    "Checkpoint 'Before the demo' taken",
    'checkpoint.step.taken',
  ],
  [
    UNDO,
    "'Reading what the rewind did'",
    'Reading what the rewind did',
    'checkpoint.step.rewindRead',
  ],
  [REWIND, '`Reading ${orgName} again`', 'Reading UAT again', 'checkpoint.step.readAgain'],
  [
    REWIND,
    "'Bringing back what was deleted since'",
    'Bringing back what was deleted since',
    'checkpoint.step.bringingBack',
  ],
  [
    REWIND,
    "'Making again what the recycle bin no longer holds'",
    'Making again what the recycle bin no longer holds',
    'checkpoint.step.recreating',
  ],
  [
    REWIND,
    "'Giving back what was changed since'",
    'Giving back what was changed since',
    'checkpoint.step.givingBack',
  ],
  [
    REWIND,
    "'Giving back what the deleted records held in place'",
    'Giving back what the deleted records held in place',
    'checkpoint.step.givingBackHeld',
  ],
  [
    REWIND,
    "'Putting back the links between files and records'",
    'Putting back the links between files and records',
    'checkpoint.step.relinking',
  ],
  [
    REWIND,
    "'Deleting what was created since'",
    'Deleting what was created since',
    'checkpoint.step.deleting',
  ],
  [
    REWIND,
    '`Deleting ${objectApiName}: ${',
    'Deleting Contact: 200 / 831',
    'checkpoint.step.deletingOf',
  ],
  [
    UNDO,
    "'Bringing back what the rewind deleted and giving back what it wrote over'",
    'Bringing back what the rewind deleted and giving back what it wrote over',
    'checkpoint.step.undoing',
  ],
  [
    UNDO,
    "'Sending back to the recycle bin what the rewind brought back'",
    'Sending back to the recycle bin what the rewind brought back: Contact 2 / 5',
    'checkpoint.step.undoDeleting',
  ],
  [
    UNDO,
    "'it made again'",
    'Sending back to the recycle bin what the rewind brought back, and deleting again what it ' +
      'made again: Contact 2 / 5',
    'checkpoint.step.undoDeletingAll',
  ],

  [
    `${HANDLERS}/SeedOpsHandler.ts`,
    '`Insert ${event.objectApiName}`',
    'Insert Account',
    'sync.inserting',
  ],
  [LOADER, "'Safety checks passed'", 'Safety checks passed', 'frozen.step.guardsPassed'],
  [
    'modules/frozendataset/loadTierGate.ts',
    "'Safety checks not passed'",
    'Safety checks not passed — the load is closed on production orgs',
    'frozen.step.guardsNotPassed',
  ],
  [
    'modules/frozendataset/loadTierGate.ts',
    "'Running the safety checks'",
    'Running the safety checks',
    'frozen.phase.guards',
  ],
  [
    LOADER,
    "'Reading the mapping of earlier loads'",
    'Reading the mapping of earlier loads',
    'frozen.phase.mapping',
  ],
  [LOADER, '`Mapping read: ${', 'Mapping read: 2 earlier load(s)', 'frozen.step.mappingRead'],
  [
    LOADER,
    "'Mapping not read, nothing written'",
    'Mapping not read, nothing written — EACCES',
    'frozen.step.mappingNotRead',
  ],
  [LOADER, "'Selecting the root folder'", 'Selecting the root folder', 'frozen.phase.pilot'],
  [
    LOADER,
    '`Root folder selected: ${',
    'Root folder selected: 12 record(s)',
    'frozen.step.rootSelected',
  ],
  [
    LOADER,
    "'Root folder not selected'",
    'Root folder not selected — no folder matches',
    'frozen.step.rootNotSelected',
  ],
  [LOADER, "'Reusing reference data'", 'Reusing reference data', 'frozen.phase.reload'],
  [LOADER, '`Reference data: ${', 'Reference data: 12 reused', 'frozen.step.referenceReused'],
  [
    LOADER,
    "'Reference data not reused'",
    'Reference data not reused — QUERY_TIMEOUT',
    'frozen.step.referenceNotReused',
  ],
  [
    LOADER,
    "'Deleting what earlier loads created'",
    'Deleting what earlier loads created',
    'frozen.phase.reload',
  ],
  [LOADER, '`Purge: ${', 'Purge: 3 deleted, 0 deactivated, 1 failed', 'frozen.step.purged'],
  [LOADER, '`Reload pass done${', 'Reload pass done', 'frozen.step.reloaded'],
  [
    LOADER,
    "'Looking up the catalog the target already holds'",
    'Looking up the catalog the target already holds',
    'frozen.phase.catalog',
  ],
  [
    LOADER,
    '`Catalog looked up: ${',
    'Catalog looked up: standard price book linked; Product2: 4 linked',
    'frozen.phase.catalog',
  ],
  [LOADER, "'Resolving record types'", 'Resolving record types', 'frozen.phase.align'],
  [
    LOADER,
    '`Schema aligned${',
    'Schema aligned — Product2: 2 found by Code__c, as the load writes them',
    'frozen.step.aligned',
  ],
  [
    LOADER,
    "'Schema not aligned'",
    'Schema not aligned — INVALID_SESSION_ID',
    'frozen.step.notAligned',
  ],
  [
    LOADER,
    "'Catalog not looked up'",
    'Catalog not looked up — QUERY_TIMEOUT',
    'frozen.step.catalogNotRead',
  ],
  [LOADER, "'Checking required fields'", 'Checking required fields', 'frozen.phase.placeholders'],
  [LOADER, "'Required fields checked'", 'Required fields checked', 'frozen.step.requiredChecked'],
  [
    LOADER,
    "'Required fields not covered'",
    'Required fields not covered — Contact.LastName has no default',
    'frozen.step.requiredNotCovered',
  ],
  [LOADER, "'Creating placeholders'", 'Creating placeholders', 'frozen.phase.placeholders'],
  [LOADER, '`Placeholders: ${', 'Placeholders: 2 created', 'frozen.step.placeholdersCreated'],
  [LOADER, '`Inserting ${objectApiName}`', 'Inserting Contact', 'sync.inserting'],
  [
    LOADER,
    'duplicates skipped, ${',
    'Contact: 10 inserted, 2 reused, 0 duplicates skipped, 1 failed',
    'frozen.step.inserted',
  ],
  [
    LOADER,
    'duplicates skipped, ${',
    'Contact: 10 inserted, 2 reused, 0 duplicates skipped, 1 failed — 1 left out',
    'frozen.step.inserted',
  ],
  [LOADER, "'Patching cycle FKs'", 'Patching cycle FKs', 'frozen.phase.pass2'],
  [LOADER, '`Pass 2: ${', 'Pass 2: 1 resolved, 0 unresolved', 'frozen.step.links'],
  [LOADER, '`Statuses: ${', 'Statuses: 3 applied, 0 refused', 'frozen.step.statuses'],
  [
    LOADER,
    '`Person contacts: ${',
    'Person contacts: 2 linked to the contact the platform wrote with their account, 1 sent as ' +
      'contacts of their own, 0 not linked',
    'frozen.step.personContacts',
  ],
  [
    LOADER,
    "person accounts' contacts not linked — ${",
    "Account: person accounts' contacts not linked — INVALID_SESSION_ID",
    'frozen.step.personContactsNotLinked',
  ],
  [
    LOADER,
    "'Persisting mapping and contract'",
    'Persisting mapping and contract',
    'frozen.phase.persist',
  ],
  [LOADER, "'Sas artifacts written'", 'Sas artifacts written', 'frozen.phase.persist'],
  [VERIFIER, "'Measuring org state'", 'Measuring org state', 'frozen.phase.verify'],
  ...(
    [
      ["'passed'", 'passed', 'verified'],
      ["'not fully checked'", 'not fully checked', 'notFullyVerified'],
      ["'partial'", 'partial', 'verifiedInPart'],
      ["'failed'", 'failed', 'notVerified'],
      ["'unstable'", 'unstable', 'verifiedUnstable'],
    ] as const
  ).map(([written, verdict, key]): Line => [
    VERIFIER,
    written,
    `Post-load verification: ${verdict} (2 measurement(s))`,
    `frozen.step.${key}`,
  ]),
  [
    SINCE,
    "'The dataset was extracted again since this load: the load is verified by its counting ' +",
    'The dataset was extracted again since this load: the load is verified by its counting contract ' +
      "alone, its presence keys and person accounts are not checked, and the new dataset's manifest " +
      'is left as it is. Load the new dataset to verify it.',
    'frozen.step.extractedSince',
  ],
  [
    SINCE,
    "'The dataset this load wrote is no longer in its folder — an extraction started there ' +",
    'The dataset this load wrote is no longer in its folder — an extraction started there since did ' +
      'not end, or the dataset was moved: the load is verified by its counting contract alone, and ' +
      'its presence keys and person accounts are not checked.',
    'frozen.step.datasetGone',
  ],
  ...(
    [
      ['completed', 'loaded'],
      ['completed-with-errors', 'loadedWithErrors'],
      ['partial', 'loadedInPart'],
      ['failed', 'notLoaded'],
    ] as const
  ).map(([status, end]): Line => [
    LOADER,
    '`Load ${report.status}`',
    `Load ${status}`,
    `frozen.step.${end}`,
  ]),
  [
    LOADER,
    '`${EMAIL_MESSAGE} after their task: ${',
    'EmailMessage after their task: 2 inserted',
    'forge.step.afterTask',
  ],

  [
    `${HANDLERS}/SeedCloneHandler.ts`,
    '`Cloning ${objectApiName}`',
    'Cloning Contact',
    'clone.object',
  ],
  [`${HANDLERS}/ForgeHandler.ts`, '`call ${progress.call} of ${', 'call 2 of 9', 'forge.step.call'],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Querying ${node.objectApiName} records...`',
    'Querying Account records...',
    'forge.step.reading',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Simulating the write of ${',
    'Simulating the write of 40 Account records: nothing is sent...',
    'forge.step.simulating',
  ],
  [
    `${STAGES}/BatchWriter.ts`,
    '`Inserting ${records.length} ${node.objectApiName} records in ${',
    'Inserting 600 Account records in 3 batch(es)...',
    'forge.step.writing',
  ],
  [
    `${STAGES}/BatchWriter.ts`,
    '`batch ${b + 1}/${batchCount} — ${',
    'batch 2/3 — 400/600 records',
    'forge.step.batch',
  ],
  [
    `${STAGES}/BatchWriter.ts`,
    "'a duplicate rule refused again, each on its own, to learn the record it matched...'",
    'Sending 1 Lead record a duplicate rule refused again, each on its own, to learn the record it matched...',
    'forge.step.ruledAgain',
  ],
  [
    `${STAGES}/BatchWriter.ts`,
    '`again without the fields ${',
    'Writing 2 Lead records again without the fields a validation rule of the target refused...',
    'forge.step.withoutFields',
  ],
  [
    `${STAGES}/UpsertedOver.ts`,
    '`Which ${objectApiName} records the target already holds could not be read (${',
    'Which Lead records the target already holds could not be read (QUERY_TIMEOUT): its rows go ' +
      'as read, and the target may refuse those it holds',
    'forge.step.heldUnread',
  ],
  [
    `${STAGES}/UpsertedOver.ts`,
    "'its rows go without the values given in place of theirs, so as to write over none, and the '",
    'Which Lead records the target already holds could not be read (QUERY_TIMEOUT): its rows go ' +
      'without the values given in place of theirs, so as to write over none, and the target may ' +
      'refuse those it creates',
    'forge.step.heldUnreadNotGiven',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    "'Simulated' : 'Completed'",
    'Completed Account: 38 succeeded, 2 failed',
    'forge.step.written',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`${ended} ${EMAIL_MESSAGE} after their task`',
    'Completed EmailMessage after their task: 3 succeeded, 0 failed',
    'forge.step.afterTask',
  ],
  [
    `${FORGE}/privateContacts.ts`,
    '`${ACCOUNT_CONTACT_RELATION} once their contact has its account`',
    'Completed AccountContactRelation once their contact has its account: 1 succeeded, 0 failed',
    'forge.step.onceAccount',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    "'Simulated' : 'Completed'",
    'Completed Account: 38 succeeded, 1 linked to records already in the target, 0 failed',
    'forge.step.done',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    "'Simulated' : 'Completed'",
    'Simulated Account: 40 would be inserted, 0 failed',
    'forge.step.simulated',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`[dry-run] ${node.objectApiName}: ${',
    '[dry-run] Account: 40 record(s) would be inserted',
    'forge.step.simulated',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`${node.objectApiName}, page ${page.pages}: ${',
    'Account, page 3: 2000 succeeded, 0 failed',
    'forge.step.page',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Mapped ${node.objectApiName} via reference-data lookup: ${',
    'Mapped RecordType via reference-data lookup: 4 resolved, 0 unmatched',
    'forge.step.linked',
  ],
  [
    `${STAGES}/FileCopier.ts`,
    '`Copying ${noun(file.objectApiName, 1)} ${at}`',
    'Copying file 2 of 9 (1.3 KB)',
    'forge.step.copyingFile',
  ],
  [
    `${STAGES}/FileCopier.ts`,
    '`Copying ${noun(file.objectApiName, 1)} ${at}`',
    'Copying attachment 201 (1.3 KB)',
    'forge.step.copyingOne',
  ],
  [
    `${STAGES}/FileCopier.ts`,
    '`Copied ${entry.copied} ${noun(',
    'Copied 1 attachment of 1',
    'forge.step.files',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Copied ${entry.copied} ${noun}${',
    'Copied 8 files of 9, 1 failed',
    'forge.step.files',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Copying files: ${',
    'Copying files: 200 of 412 copied so far',
    'forge.step.files',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Added ${added} standard price book entr${',
    'Added 1 standard price book entry the custom prices depend on',
    'forge.step.prices.added',
  ],
  [
    `${STAGES}/PriceCurrencies.ts`,
    '"price(s) in a currency the target does not hold active replaced by',
    "3 GBP → EUR: price(s) in a currency the target does not hold active replaced by the source's " +
      'own price in the currency written, for the same product and price book',
    'forge.step.prices.replaced',
  ],
  [
    `${STAGES}/PriceCurrencies.ts`,
    "'no price in the currency written in the source",
    '3 GBP → EUR: no price in the currency written in the source for the same product and price ' +
      "book, written in it at the amount converted at the source's rates",
    'forge.step.prices.converted',
  ],
  [
    `${STAGES}/PriceCurrencies.ts`,
    '"price(s) replaced by the source',
    "3 GBP → EUR: price(s) replaced by the source's own price in the currency of the record their " +
      'lines belong to, for the same product and price book',
    'forge.step.prices.replacedForLines',
  ],
  [
    `${STAGES}/PriceCurrencies.ts`,
    "'product and price book, written in it at its amount converted'",
    '3 GBP → EUR: no price in the currency of the record their lines belong to in the source for ' +
      'the same product and price book, written in it at its amount converted',
    'forge.step.prices.convertedForLines',
  ],
  [
    `${STAGES}/PriceCurrencies.ts`,
    "'product and price book, and the price goes in another currency for other lines: the '",
    '3 GBP → EUR: no price in the currency of the record their lines belong to in the source for ' +
      'the same product and price book, and the price goes in another currency for other lines: ' +
      'the target refuses the lines of a record in it',
    'forge.step.prices.leftForLines',
  ],
  [
    `${STAGES}/DraftStatuses.ts`,
    'back to ${String(known.draft)} `',
    'Set 2 Order records back to Draft to write OrderItem under them',
    'forge.step.drafts',
  ],
  [
    `${STAGES}/StatusRestorer.ts`,
    '`Restored the status of ${',
    'Restored the status of 2/2 Order records written as drafts',
    'forge.step.statuses',
  ],
  [
    `${STAGES}/ArticlePublisher.ts`,
    '`Published ${done}/${owed} ${objectApiName} articles written as drafts`',
    'Published 2/3 Knowledge__kav articles written as drafts',
    'forge.step.published',
  ],
  [
    `${STAGES}/CycleFkPatcher.ts`,
    '`Pass 2 (cycle FK update): ${',
    'Pass 2 (cycle FK update): 3/4 resolved',
    'forge.step.links',
  ],
  [
    `${STAGES}/CycleFkPatcher.ts`,
    '`; cancelled with ${',
    'Pass 2 (cycle FK update): 3/4 resolved; cancelled with 1 not sent',
    'forge.step.links',
  ],
  [
    `${STAGES}/SimulatedSecondPass.ts`,
    '`[dry-run] second pass: ${',
    '[dry-run] second pass: 1 lookup would stay empty once every record is written: see errors',
    'frozen.phase.pass2',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Skipped ${node.objectApiName} (not in the target org)`',
    'Skipped Acme__Site__c (not in the target org)',
    'forge.step.skipped',
  ],
  [
    LOADER,
    '`Skipped ${objectApiName} — ${',
    'Skipped Acme__Site__c — not in the target',
    'forge.step.skipped',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Held back ${objectApiName}, nothing written, ${',
    'Held back Contact, nothing written, 4 failed: every record needs Account, excluded from this run.',
    'forge.step.heldBack',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    'held back, as decided on the gaps`',
    'Contact: 2 records held back, as decided on the gaps',
    'forge.step.heldRows',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Error on ${node.objectApiName}: ${',
    'Error on Contact: INVALID_FIELD',
    'forge.step.failed',
  ],
  [
    `${FORGE}/neverSent.ts`,
    '`Failed all ${objectApiName} records: ${count} failed${',
    'Failed all Contact records: 4 failed',
    'forge.step.allFailed',
  ],
  [
    `${FORGE}/neverSent.ts`,
    '`Sent no ${objectApiName} record: ${count} not sent`',
    'Sent no Contact record: 4 not sent',
    'forge.step.noneSent',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`failed (>50%)${',
    '3/4 Contact records failed (>50%) — the records that cannot be written without one of those ' +
      'not written are held back',
    'forge.step.mostFailed',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Stopped ${node.objectApiName}`',
    'Stopped Contact: 200 succeeded, 0 failed, 631 not sent',
    'forge.step.stopped',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`Stopped ${EMAIL_MESSAGE} after their task`',
    'Stopped EmailMessage after their task: 1 succeeded, 2 not sent',
    'forge.step.stopped',
  ],
  [
    `${FORGE}/privateContacts.ts`,
    '`Stopped ${once}`',
    'Stopped AccountContactRelation once their contact has its account: 1 succeeded, 2 not sent',
    'forge.step.stopped',
  ],
  [
    `${FORGE}/ForgeExecutor.ts`,
    '`${node.objectApiName}: ${waitingForTheirTask(waiting)}`',
    'EmailMessage: 3 on a case waiting for their tasks',
    'forge.step.waitingForTask',
  ],
  [
    `${FORGE}/unreachedCalls.ts`,
    '`[waiting] ${what}: ',
    '[waiting] Contact: a call never reached the target (UAT could not be reached). Sent again in 5 s (1 of 6).',
    'forge.step.waiting',
  ],
  [
    `${FORGE}/unreachedCalls.ts`,
    "`the answer to ${update ? 'an update' : 'a call'} was lost`",
    '[waiting] Contact: the answer to an update was lost (socket hang up). Sent again in 2 s (1 of 3).',
    'forge.step.waitingAfterUpdate',
  ],
  [
    `${FORGE}/unreachedCalls.ts`,
    "`the answer to ${update ? 'an update' : 'a call'} was lost`",
    '[waiting] ContentDocumentLink: the answer to a call was lost (socket hang up). Sent again in 2 s (1 of 3).',
    'forge.step.waitingAfterCall',
  ],
  // A line of its own words, or a note, under the name of the object it is about.
  [
    'modules/sync/SyncFiles.ts',
    '`${objectApiName}: ${event.message}`',
    'ContentVersion: Copying files: 1 of 3 copied so far',
    'part.ofAnObject',
  ],
  [
    `${STAGES}/orderLinePrices.ts`,
    '`${before}${objectName}: ${note}`',
    'PricebookEntry: The standard prices the target holds could not be read, so a price that uses ' +
      'one (UseStandardPrice) goes at its own amount, which the target refuses where its standard ' +
      'price has another. QUERY_TIMEOUT: too long',
    'part.ofAnObject',
  ],
];

const LINES = [...RUNS, ...STEPS];

const CLONE = `${FORGE}/ForgeExecutor.ts`;
const PLATFORM = 'core/common/platformRecords.ts';
const PLATFORM_NOTES = `${STAGES}/platformNotes.ts`;
const FEED_POSTS = 'core/common/feedPostsOfTheRun.ts';
const LOCKS = `${STAGES}/lockedSends.ts`;
const REFUSERS = `${STAGES}/BatchWriter.ts`;
const UNIQUES = `${FORGE}/uniquePersonalFields.ts`;
const CLEANUP = `${HANDLERS}/DataOpsCleanupHandler.ts`;

/** Where a part of a line is written, the words of it the source holds, a line that says it, and its keys. */
type Said = readonly [file: string, written: string, text: string, parts: readonly string[]];

const written = (said: string): string => `Completed Task: 4 succeeded, ${said}, 0 failed`;
const failed = (said: string): string => `Completed Task: 4 succeeded, 9 failed, 2 of them ${said}`;
const heldBack = (why: string): string => `Held back Task, nothing written, 4 failed: ${why}.`;

/** What a line says after its first words. */
const PARTS: readonly Said[] = [
  // What the rows of a clone go without, are read again for, or are linked to.
  [
    CLONE,
    "'the standard price of its product, which it may not go without, changed since the sample'",
    'Completed PricebookEntry: 4 succeeded, 0 failed, 2 left aside: the standard price of its ' +
      'product, which it may not go without, changed since the sample',
    ['succeeded', 'failed', 'leftAside', 'asideStandardPrice'],
  ],
  [
    CLONE,
    '`under the ${parent} records read after it`',
    'dry-run Product2: 3 more record(s) would be inserted, under the PricebookEntry records read ' +
      'after it',
    ['toInsert', 'underReadAfter'],
  ],
  [
    CLONE,
    '`which the ${objectApiName} records read after it cannot be written without`',
    'dry-run Product2: 3 more record(s) would be inserted, which the Quote records read after it ' +
      'cannot be written without',
    ['toInsert', 'neededReadAfter'],
  ],
  [
    CLONE,
    "'named by records read after the catalog'",
    'dry-run Product2: 1 more record(s) would be inserted, named by records read after the catalog',
    ['toInsert', 'namedAfterCatalog'],
  ],
  [
    CLONE,
    "'named by its own records read before them'",
    'dry-run Product2: 1 more record(s) would be inserted, named by its own records read before them',
    ['toInsert', 'namedByItsOwn'],
  ],
  [
    CLONE,
    "'for what the catalog read again brought'",
    'dry-run Product2: 1 more record(s) would be inserted, for what the catalog read again brought',
    ['toInsert', 'broughtByCatalog'],
  ],
  [
    CLONE,
    'which the platform fills (the owner with the user the run writes as): ${fields}`',
    'Completed Case: 4 succeeded, 0 failed, written without a lookup naming a record the target ' +
      'does not hold, which the platform fills (the owner with the user the run writes as): ' +
      'OwnerId on 3, Reviewer__c on 1',
    ['succeeded', 'failed', 'withoutLookupFilled', 'fieldOnRows', 'fieldOnRows'],
  ],
  [
    CLONE,
    '`, written without ${fields}: the target holds no record of these ids, outside the run`',
    'Completed Case: 4 succeeded, 0 failed, written without WhatId on 3, Ref__c on 1: the target ' +
      'holds no record of these ids, outside the run',
    ['succeeded', 'failed', 'withoutLookup', 'fieldOnRows', 'idsNotHeld'],
  ],
  [
    CLONE,
    '`, written without ${fields}: the record it names is held back by the run`',
    'Completed Task: 4 succeeded, 0 failed, written without WhatId on 162: the record it names is ' +
      'held back by the run',
    ['succeeded', 'failed', 'withoutLookup', 'namesHeldBack'],
  ],
  [
    CLONE,
    'the target holds their owner inactive`',
    'Completed Case: 4 succeeded, 0 failed, written with the user the run writes as for owner on ' +
      '2: the target holds their owner inactive',
    ['succeeded', 'failed', 'withRunUser'],
  ],
  [
    CLONE,
    "`${count} linked without the source's ${field}: the target's record keeps its own`",
    "Completed OpportunityTeamMember: 0 succeeded, 0 failed, 3 linked without the source's " +
      "TeamMemberRole: the target's record keeps its own",
    ['succeeded', 'failed', 'linkedKeepsOwn'],
  ],
  [
    CLONE,
    '`${count} linked whose ${field} was not read: the platform writes the record with the ` +',
    'Simulated OpportunitySplit: 0 would be inserted, 3 linked whose SplitNote was not read: the ' +
      'platform writes the record with the opportunity, which a dry run does not write',
    ['toInsert', 'linkedUnread'],
  ],
  [
    CLONE,
    "'amount as read, not converted',",
    'Completed PricebookEntry: 4 succeeded, 0 failed, 3 GBP → USD, 1 EUR → USD: no price in the ' +
      'currency written in the source for the same product and price book, written in it at its ' +
      'amount as read, not converted',
    ['succeeded', 'failed', 'pricesAsRead'],
  ],
  [
    CLONE,
    "`prices written in the target's one currency, which it did not say: ${counted(unread)}, at ` +",
    "Completed PricebookEntry: 4 succeeded, 0 failed, prices written in the target's one currency, " +
      'which it did not say: 3 GBP, 1 EUR, at their amount as read, not converted',
    ['succeeded', 'failed', 'pricesOneCurrency'],
  ],
  [
    `${STAGES}/simulatedPrices.ts`,
    'the prices the target holds already could not be read ` +',
    'dry-run PricebookEntry: the prices the target holds already could not be read (QUERY_TIMEOUT: ' +
      'too long), so one of them is counted among the records to insert, where the run links it',
    ['pricesHeldUnread'],
  ],
  [
    `${STAGES}/simulatedPrices.ts`,
    '${linked.size} fewer would be inserted, linked to the ` +',
    'dry-run PricebookEntry: 2 fewer would be inserted, linked to the prices the target holds of ' +
      'the same products in the same price book, which keep their amount',
    ['pricesLinked'],
  ],
  [
    `${STAGES}/simulatedPrices.ts`,
    "`same price book, which keep${one ? 's its' : ' their'} amount`",
    'dry-run PricebookEntry: 1 fewer would be inserted, linked to the price the target holds of ' +
      'the same product in the same price book, which keeps its amount',
    ['pricesLinked'],
  ],
  [
    `${STAGES}/platformRowsAtTheGate.ts`,
    'fewer would be inserted, which the run does not send`',
    '[dry-run] EmailMessageRelation: 2 fewer would be inserted, which the run does not send',
    ['fewerNotSent'],
  ],
  [
    UNIQUES,
    '`the value the run wrote in ${fields}, anonymized or cut`',
    'dry-run Contact: 2 would be refused, the value the run wrote in Email__c, Ref__c, anonymized ' +
      'or cut, meeting one the target would hold in a field it keeps unique: a row is linked to ' +
      'the record holding its value only by a field written as read',
    ['refusedAsUnique'],
  ],
  [
    UNIQUES,
    '`the contact point the run drew in ${fields}`',
    'dry-run Contact: 1 would be refused, the contact point the run drew in Email__c, meeting one ' +
      'the target would hold in a field it keeps unique: a row is linked to the record holding its ' +
      'value only by a field written as read',
    ['drawnAsUnique'],
  ],
  [
    UNIQUES,
    '`the phone number kept for fiction in ${fields}, written as read`',
    'dry-run Contact: 1 would be refused, the phone number kept for fiction in Phone__c, written ' +
      'as read, meeting one the target would hold in a field it keeps unique: the run replaces the ' +
      'names, so nothing tells whether the record holding it is the same person’s',
    ['fictionalAsUnique'],
  ],

  // What a frozen load says of the contacts, the roles and the verdict of a load.
  [
    LOADER,
    '`${linked} linked to the contact the platform wrote with ` +',
    'Contact: 5 inserted, 2 reused, 0 duplicates skipped, 0 failed, 2 linked to the contact the ' +
      'platform wrote with their person account, 1 sent as a contact of its own: the target holds ' +
      "its account as a business account, 3 not written: a person account's contact goes in with " +
      'its account',
    ['contactsLinked', 'contactsOfTheirOwn', 'contactsNotWritten'],
  ],
  ...(
    [
      ["'the load was cancelled before the update'", ['rolesLeft', 'cancelledBeforeUpdate']],
      ["'no answer came for it'", ['rolesLeft', 'noAnswer']],
      ["outcome.errors.join('; ') || 'refused'", ['rolesLeftRefused']],
    ] as const
  ).map(([written, parts]): Said => [
    LOADER,
    written,
    'OpportunityContactRole: 0 inserted, 3 reused, 0 duplicates skipped, 0 failed, 3 written by ' +
      'the platform with their opportunity, for its contact, 2 of them left as it wrote them, ' +
      `without the fields of the source's role: ${written.replace(/^.*\|\| /, '').replaceAll("'", '')}`,
    ['withRole', ...parts],
  ]),
  [
    VERIFIER,
    '`; the verdict could not be written into the manifest: ${verdict.manifestNotWritten}`',
    'Post-load verification: passed (2 measurement(s)); the verdict could not be written into the ' +
      'manifest: EACCES: permission denied',
    ['verdictNotKept'],
  ],
  [
    CLONE,
    '`${carry.succeeded} succeeded`',
    'Task, page 2: 4 succeeded, 1 failed',
    ['succeeded', 'failed'],
  ],
  [
    `${FORGE}/upsertWords.ts`,
    '`${rows} would be inserted`',
    'Simulated Task: 4 would be inserted, 0 failed',
    ['toInsert', 'failed'],
  ],
  [
    CLONE,
    'fewer would be inserted, linked to the ',
    '[dry-run] Task: 3 fewer would be inserted, linked to the record the target holds under the ' +
      'same Code__c, which its refusal of the row names',
    ['fewerToInsert', 'linkedUnderKey'],
  ],
  [
    CLONE,
    'the run creates under the same ',
    '[dry-run] Task: 3 fewer would be inserted, linked to the records the run creates under the ' +
      'same Code__c, Ref__c, which its refusal of the row names',
    ['fewerToInsert', 'linkedUnderOwnKey'],
  ],
  [
    `${FORGE}/upsertWords.ts`,
    "'(inserted, or updated where the target holds the value)'",
    '[dry-run] Task: 4 record(s) would be upserted on Key__c (inserted, or updated where the ' +
      'target holds the value)',
    ['toUpsert'],
  ],
  [
    `${FORGE}/upsertWords.ts`,
    'updated through their external id (a field empty in the source, ',
    written(
      '3 updated through their external id (a field empty in the source, or that only an insert ' +
        "sets, keeps the target's value)",
    ),
    ['succeeded', 'updated', 'failed'],
  ],
  [
    CLONE,
    'linked to records already in the target`',
    written('2 linked to records already in the target'),
    ['succeeded', 'linkedToHeld', 'failed'],
  ],
  [
    CLONE,
    "'the run created (the target refused them as copies of those)'",
    written('2 linked to records the run created (the target refused them as copies of those)'),
    ['succeeded', 'linkedToOwn', 'failed'],
  ],
  ...(
    [
      ['their email', 'withEmail'],
      ['their person account', 'withAccount'],
      ['their contact', 'withContact'],
      ['their task', 'withTask'],
      ['their event', 'withEvent'],
      ['their opportunity, for its owner', 'withOwner'],
      ['their opportunity, for its contact', 'withRole'],
    ] as const
  ).map(([record, key]): Said => [
    PLATFORM,
    `return '${record}'`,
    written(`2 written by the platform with ${record}`),
    ['succeeded', key, 'failed'],
  ]),
  // The entries of a feed: linked to their own, told by a simulation, and sent unasked.
  [
    PLATFORM,
    "return 'the record or the email they tell of'",
    'Completed FeedItem: 4 succeeded, 2 written by the platform with the record or the email ' +
      'they tell of, 0 failed',
    ['succeeded', 'withWhatTheyTellOf', 'failed'],
  ],
  [
    FEED_POSTS,
    'the one it finds there and does not send it',
    'Simulated FeedItem: 5 would be inserted, 0 failed, up to 3 of them written by the platform ' +
      'with the record or the email they tell of, where the target follows it: a run links each ' +
      'to the one it finds there and does not send it',
    ['toInsert', 'failed', 'feedPostsMaybe'],
  ],
  [
    FEED_POSTS,
    '`looked up, so ${records} went as read and may stand beside them: ${why}`',
    'Completed FeedItem: 4 succeeded, 0 failed, the posts Salesforce wrote in the target for the ' +
      'records created and the emails were not looked up, so 4 went as read and may stand ' +
      'beside them: INVALID_TYPE: no FeedItem, here',
    ['succeeded', 'failed', 'feedPostsUnread'],
  ],
  [
    FEED_POSTS,
    '`${records} went as read, with the comments left on them, and may stand beside the posts ` +',
    'Completed FeedItem: 4 succeeded, 2 written by the platform with the record or the email they ' +
      'tell of, 0 failed, 3 went as read, with the comments left on them, and may stand beside ' +
      'the posts Salesforce wrote: which email, comment, activity or article each tells of could ' +
      'not be told',
    ['succeeded', 'withWhatTheyTellOf', 'failed', 'feedPostsUntied'],
  ],
  [
    PLATFORM_NOTES,
    'of them outside the sample, with an account the run wrote',
    written(
      '10 written by the platform with their person account (3 of them outside the sample, with ' +
        'an account the run wrote)',
    ),
    ['succeeded', 'withAccount', 'outsideTheSample', 'failed'],
  ],
  [
    PLATFORM_NOTES,
    "given the source's fields ${",
    written(
      "2 written by the platform with their opportunity, for its contact, 1 given the source's " +
        'fields it lacked',
    ),
    ['succeeded', 'withRole', 'givenFields', 'failed'],
  ],
  ...(
    [
      [
        "`${given} of the relations linked given the source's fields ` +",
        "3 of the relations linked given the source's fields they lacked",
        'givenRelation',
      ],
      [
        "`${would} of the relations linked would be given the source's fields ` +",
        "1 of the relations linked would be given the source's fields it lacks (IsActive, Roles)",
        'wouldGiveRelation',
      ],
      [
        '`${without} linked without ${now.without.fields.join(',
        '2 linked without Roles, which the target refused (INVALID_FIELD, Roles)',
        'linkedWithout',
      ],
      [
        '`the others left as the target holds them (${',
        'the others left as the target holds them (UNABLE_TO_LOCK_ROW)',
        'othersLeft',
      ],
      [
        "'keeps its' : 'keep their'} own value of ` +",
        '2 keep their own value of IsActive, Roles, which the source holds another of',
        'keepsOwn',
      ],
    ] as const
  ).map(([source, part, key]): Said => [
    `${STAGES}/DirectRelations.ts`,
    source,
    `Completed AccountContactRelation: 1 succeeded, 4 written by the platform with their contact, 0 failed, ${part}`,
    ['succeeded', 'withContact', 'failed', key],
  ]),
  [
    PLATFORM_NOTES,
    'on the team of their opportunity in the target already',
    written('2 on the team of their opportunity in the target already'),
    ['succeeded', 'inTheTeam', 'failed'],
  ],
  [
    `${STAGES}/SyncedQuoteLines.ts`,
    'with its opportunity: taken rather than written twice${fields}`',
    "Completed Task: 4 succeeded (2 of them the platform's copies of their opportunity products, " +
      'made as the quote syncs with its opportunity: taken rather than written twice, 1 given ' +
      'the fields the copy lacked), 0 failed',
    ['succeeded', 'platformCopies', 'givenCopyFields', 'failed'],
  ],
  [
    CLONE,
    'already in the target, written before the run stopped`',
    written('2 already in the target, written before the run stopped'),
    ['succeeded', 'writtenBefore', 'failed'],
  ],
  [
    CLONE,
    'already in the target from the run retried`',
    written('2 already in the target from the run retried'),
    ['succeeded', 'writtenByRetried', 'failed'],
  ],
  [
    CLONE,
    'already in the target without Salesforce naming the record — their children lose the link)`',
    'Completed Task: 4 succeeded, 2 failed (1 already in the target without Salesforce naming the ' +
      'record — their children lose the link)',
    ['succeeded', 'failed', 'unnamed'],
  ],
  [
    CLONE,
    '`${notSent} not sent`',
    'Stopped Task: 4 succeeded, 0 failed, 9 not sent',
    ['succeeded', 'failed', 'notSent'],
  ],
  [
    `${STAGES}/CycleFkPatcher.ts`,
    '`; cancelled with ${',
    'Pass 2 (cycle FK update): 3/4 resolved; cancelled with 1 not sent',
    ['cancelledNotSent'],
  ],
  [
    `${STAGES}/CycleFkPatcher.ts`,
    "'1 lookup set to another record since, left as it is'",
    'Pass 2 (cycle FK update): 3/4 resolved; 1 lookup set to another record since, left as it is',
    ['lookupsSetSince'],
  ],
  [
    `${STAGES}/CycleFkPatcher.ts`,
    'lookups set to another record since, left as they are`',
    'Pass 2 (cycle FK update): 3/6 resolved; 2 lookups set to another record since, left as ' +
      'they are; cancelled with 1 not sent',
    ['lookupsSetSince', 'cancelledNotSent'],
  ],
  [
    `${STAGES}/StatusRestorer.ts`,
    '`; ${String(count)} given another status since, left as ${',
    'Restored the status of 2/3 Order records written as drafts; 1 given another status since, ' +
      'left as it is',
    ['statusSetSince'],
  ],
  [
    CLONE,
    "'stopped after their task'",
    'Completed EmailMessage: 1 succeeded, 0 failed, 2 on a case waiting for their tasks; stopped ' +
      'after their task: 1 succeeded, 0 failed, 1 not sent',
    ['succeeded', 'failed', 'waitingForTask', 'stoppedAfterTask', 'succeeded', 'failed', 'notSent'],
  ],
  [
    CLONE,
    "'after their task'",
    'Completed EmailMessage: 1 succeeded, 0 failed, 1 on a case waiting for its task; after their ' +
      'task: 1 succeeded, 0 failed',
    ['succeeded', 'failed', 'waitingForTask', 'afterTask', 'succeeded', 'failed'],
  ],
  [
    CLONE,
    "'stopped: '",
    'EmailMessage: 2 on a case waiting for their tasks; stopped: 2 not sent',
    ['stopped', 'notSent'],
  ],
  [
    CLONE,
    "'held back for want of their parent'",
    failed('held back for want of their parent'),
    ['succeeded', 'failed', 'heldParent'],
  ],
  [
    CLONE,
    "'held back for a record type closed to the user the run writes as'",
    failed('held back for a record type closed to the user the run writes as'),
    ['succeeded', 'failed', 'heldTypeClosed'],
  ],
  [
    CLONE,
    "'held back for a record type the target has none of'",
    failed('held back for a record type the target has none of'),
    ['succeeded', 'failed', 'heldTypeMissing'],
  ],
  [
    `${FORGE}/privateContacts.ts`,
    "'held back, their contact without an account in the target'",
    failed('held back, their contact without an account in the target'),
    ['succeeded', 'failed', 'heldPrivateContact'],
  ],
  [
    `${FORGE}/privateContacts.ts`,
    "'held back, the records that need them not going in'",
    failed('held back, the records that need them not going in'),
    ['succeeded', 'failed', 'heldForNobody'],
  ],
  [
    CLONE,
    "', excluded from this run'",
    failed('held back for want of Quote, Order, excluded from this run'),
    ['succeeded', 'failed', 'heldFor', 'leftOutOfRun'],
  ],
  [
    CLONE,
    "', which the target org takes no insert of'",
    failed(
      'held back, named only by records held back for Quote, which the target org takes no insert of',
    ),
    ['succeeded', 'failed', 'heldNamedOnly', 'noInsertTaken'],
  ],
  [
    CLONE,
    '`held back for want of ${list}`',
    '[dry-run] Task: 4 record(s) would be inserted, 2 failed, held back for want of Quote, which ' +
      'the target org does not have',
    ['toInsert', 'failed', 'allHeldFor', 'notHad'],
  ],
  [
    CLONE,
    '`held back, named only by records held back for ${list}`',
    '[dry-run] Task: 4 fewer would be inserted, 2 more failed, held back, named only by records ' +
      'held back for Quote, excluded from this run',
    ['fewerToInsert', 'failed', 'allHeldNamedOnly', 'leftOutOfRun'],
  ],
  [
    `${FORGE}/stages/recordsNotWritten.ts`,
    'contact goes in with its account, which this run did not write"',
    failed(
      "not sent: a person account's contact goes in with its account, which this run did not write",
    ),
    ['succeeded', 'failed', 'accountNotWritten'],
  ],
  [
    `${FORGE}/stages/recordsNotWritten.ts`,
    'and the one the platform wrote was not found"',
    failed(
      "not sent: a person account's contact goes in with its account, and the one the platform " +
        'wrote was not found',
    ),
    ['succeeded', 'failed', 'contactNotFound'],
  ],
  [
    CLONE,
    '`every record needs ${',
    `${heldBack('every record needs Quote, excluded from this run')} Objects that cannot be written ` +
      'without it will be skipped.',
    ['failed', 'everyNeeds', 'leftOutOfRun', 'neededSkipped'],
  ],
  [
    CLONE,
    '`the only records that name its records are held back for ${',
    heldBack(
      'the only records that name its records are held back for Quote, excluded from this run',
    ),
    ['failed', 'onlyNamedByHeld', 'leftOutOfRun'],
  ],
  [
    CLONE,
    'that name the rest are held back for ${',
    heldBack(
      '3 of its records need Quote, and the only records that name the rest are held back for ' +
        'Order, excluded from this run',
    ),
    ['failed', 'someNeed', 'restNamedByHeld', 'leftOutOfRun'],
  ],
  [
    `${FORGE}/privateContacts.ts`,
    "'points at a parent this run did not write'",
    heldBack(
      'every record points at a parent this run did not write, or is a relation of a contact ' +
        'without an account in the target, which refuses it',
    ),
    ['failed', 'everyWithoutParent', 'everyPrivateContact'],
  ],
  [
    `${FORGE}/privateContacts.ts`,
    "'was read for records that do not go in'",
    heldBack(
      'every record points at a parent this run did not write, or was read for records that do ' +
        'not go in',
    ),
    ['failed', 'everyWithoutParent', 'everyForNobody'],
  ],
  [
    CLONE,
    "every record is a person account's contact, which the platform writes with ",
    heldBack(
      "every record is a person account's contact, which the platform writes with its account, " +
        'and the run has none of them in the target',
    ),
    ['failed', 'everyWithTheirAccount'],
  ],
  [
    CLONE,
    'the records that cannot be written without one of those not written are held back',
    '3/4 Contact records failed (>50%) — the records that cannot be written without one of those ' +
      'not written are held back',
    ['neededHeld'],
  ],
  [CLONE, '(parent failed)`', 'Skipped Task (parent failed): 3 failed', ['parentFailed', 'failed']],
  [CLONE, "'excluded'", 'Skipped Task (excluded)', ['excluded']],
  [
    `${FORGE}/ScopedSoqlBuilder.ts`,
    "'no parent in cache and not the root'",
    'Skipped Task (out of scope: no parent in cache and not the root)',
    ['noParentRead'],
  ],
  [
    CLONE,
    "'the clone holds none of its records)'",
    'Skipped Task (target org rejects inserts on this entity; the clone holds none of its records)',
    ['noInsert', 'cloneHoldsNone'],
  ],
  [
    CLONE,
    "'its records under what the run read)'",
    'Skipped Task (not in the target org; the source holds none of its records under what the run ' +
      'read)',
    ['notInTarget', 'sourceHoldsNone'],
  ],
  [
    CLONE,
    'nothing the run read names ',
    'Skipped Task (not in the target org; nothing the run read names its records)',
    ['notInTarget', 'nothingNames'],
  ],
  [
    LOADER,
    '`Not present in target org: ${detail}. `',
    'Skipped Task — Not present in target org: not found (404). Deploy it to the target, or give ' +
      'the loading user Read on it, then load again; or leave it out of the configuration ' +
      '(excludedObjects) and extract again',
    ['notPresent'],
  ],
  [
    LOADER,
    '`Not createable in target org: ${',
    'Skipped Task — Not createable in target org: 4 records of the dataset not loaded. Give the ' +
      'loading user Create on it in a permission set, where the platform lets a user create it; ' +
      'otherwise leave it out of the configuration (excludedObjects) and extract again',
    ['notCreateable'],
  ],
  ...(
    [
      [
        "'validation-rule': 'a validation rule'",
        'a validation rule of the target',
        'refusedByRule',
      ],
      [
        "'restricted-picklist': 'a restricted picklist'",
        'a restricted picklist of the target',
        'refusedByPicklist',
      ],
      ["'lookup-filter': 'a lookup filter'", 'a lookup filter of the target', 'refusedByFilter'],
      [
        "'inactive-owner': 'the owner being inactive there'",
        'the target, the owner being inactive there,',
        'refusedForOwner',
      ],
      [
        "'invalid-email': 'the email address being none it takes'",
        'the target, the email address being none it takes,',
        'refusedForEmail',
      ],
      // Several refused fields of the same rows.
      [
        '`${said} of the target`',
        'a validation rule, a restricted picklist or a lookup filter of the target',
        'refusedByRule',
        'refusedByPicklist',
        'refusedByFilter',
      ],
      [
        "`the target, ${why.join(' and ')},`",
        'the target, the owner being inactive there and the email address being none it takes,',
        'refusedForOwner',
        'refusedForEmail',
      ],
      [
        '`${rules} or ${itself}`',
        'a restricted picklist or a lookup filter of the target or the target, the email address ' +
          'being none it takes,',
        'refusedByPicklist',
        'refusedByFilter',
        'refusedForEmail',
      ],
    ] as const
  ).map(([source, refuser, ...keys]): Said => [
    REFUSERS,
    source,
    `Writing 2 Task records again without the fields ${refuser} refused...`,
    keys,
  ]),
  [
    REFUSERS,
    "', or with another form of an address or a number that reaches no one...'",
    'Writing 2 Task records again without the fields a validation rule of the target refused, or ' +
      'with another form of an address or a number that reaches no one...',
    ['refusedByRule', 'otherForm'],
  ],
  [
    CLONE,
    "'sent on their own: the target wrote none with their account'",
    "Completed Contact: 4 succeeded, 0 failed, 1 person account's contact sent on their own: the " +
      'target wrote none with their account',
    ['succeeded', 'failed', 'sentOnTheirOwn'],
  ],
  [
    CLONE,
    'read by id for the ${',
    'Completed Task: 4 succeeded, 0 failed, 2 read by id for the Quote, Order records that cannot ' +
      'be written without them',
    ['succeeded', 'failed', 'readById'],
  ],
  [
    CLONE,
    'records cannot be written without: read by id, ',
    '[dry-run] Task: 4 record(s) would be inserted, which the Quote, Order records cannot be ' +
      'written without: read by id, nothing read under them',
    ['toInsert', 'neededRead'],
  ],
  [
    CLONE,
    "at a time after the target's automation hit a ",
    "Completed Task: 4 succeeded, 0 failed, 4 sent 2 at a time after the target's automation hit a " +
      'Salesforce limit',
    ['succeeded', 'failed', 'smaller'],
  ],
  [
    LOCKS,
    'refused for a record lock and sent again, ${',
    'Completed Task: 4 succeeded, 0 failed, 4 refused for a record lock and sent again, once: 4 ' +
      'written',
    ['succeeded', 'failed', 'lockedOnce', 'written'],
  ],
  [
    LOCKS,
    'refused for another reason`',
    'Completed Task: 4 succeeded, 2 failed, 6 refused for a record lock and sent again, up to 3 ' +
      'times: 4 written, 1 still refused for the lock, 1 refused for another reason',
    ['succeeded', 'failed', 'lockedAgain', 'written', 'stillLocked', 'refusedOtherwise'],
  ],
  [
    `${HANDLERS}/DataOpsHandler.ts`,
    'from the recycle bin`',
    'Restored Contact (10/12, 1 unchanged, 1 from the recycle bin)',
    ['unchanged', 'fromTheBin'],
  ],
  [
    CLONE,
    '`Mapped ${node.objectApiName} via reference-data lookup: ${',
    'Mapped RecordType via reference-data lookup: 4 resolved, 0 unmatched',
    ['matched', 'unmatched'],
  ],
  [
    `${STAGES}/SimulatedSecondPass.ts`,
    'would stay empty once every record ',
    '[dry-run] second pass: 2 lookups would stay empty once every record is written: see errors',
    ['wouldStayEmpty'],
  ],
  [
    `${STAGES}/SimulatedSecondPass.ts`,
    '`the validation rules of ${objectApiName} could not be read (${reason}): whether one ',
    '[dry-run] second pass: the validation rules of Case could not be read (QUERY_TIMEOUT): ' +
      'whether one refuses the update that fills in its lookups is not known',
    ['rulesUnread'],
  ],
  [CLEANUP, '`stale-${', 'Delete 5 Lead record(s): stale-180d', ['stale']],
  [CLEANUP, '`orphans-${', 'Delete 5 Lead record(s): orphans-Site__c', ['leavingEmpty']],
  [CLEANUP, '`duplicates-${', 'Delete 5 Lead record(s): duplicates-Email', ['repeating']],
  [
    LOADER,
    'duplicates skipped, ${',
    'EmailMessage after their task: 2 inserted, 1 reused, 0 duplicates skipped, 1 failed',
    ['inserted', 'reused', 'duplicates', 'failed'],
  ],
  [
    LOADER,
    '`${objectApiName} not looked up — ${notAsked}`',
    'Catalog looked up: standard price book linked; Product2: 4 linked; Site__c not looked up — ' +
      'QUERY_TIMEOUT',
    ['standardBookLinked', 'linkedOf', 'notLookedUp'],
  ],
  [
    LOADER,
    "'standard price book not found'",
    'Catalog looked up: standard price book not found; Product2: 4 linked',
    ['standardBookMissing', 'linkedOf'],
  ],
  [
    LOADER,
    'left empty`',
    'Schema aligned — Product2: 2 not looked up, Code__c, Ref__c left empty',
    ['keyLeftEmpty'],
  ],
  [
    LOADER,
    "found by ${keyFields.join(', ')}, as the load writes `",
    'Schema aligned — Product2: 2 found by Code__c, Ref__c, as the load writes them',
    ['foundByKey'],
  ],
  [
    LOADER,
    'which the platform does not delete`',
    'Schema aligned — Product2: 2 found by Code__c, which the platform does not delete',
    ['foundAndKept'],
  ],
  [
    LOADER,
    'the load was cancelled first`',
    'Purge: 3 deleted, 0 deactivated, 1 failed, 2 not purged: the load was cancelled first',
    ['keptByCancel'],
  ],
  [
    LOADER,
    'the load failed`',
    'Placeholders: 3 created, 2 not created: the load failed — QUERY_TIMEOUT',
    ['keptByFailure'],
  ],
  [
    'modules/frozendataset/purgedRecords.ts',
    'already gone`',
    'Purge: 3 deleted, 0 deactivated, 1 failed, 2 already gone',
    ['alreadyGone'],
  ],
  [
    LOADER,
    'refused at first, sent again once the rest had gone: ${',
    'Reload pass done — 3 refused at first, sent again once the rest had gone: 2 went, 1 refused ' +
      'again',
    ['refusedFirst', 'went', 'refusedAgain'],
  ],
  [
    LOADER,
    'record(s) left in place of a load recorded before loads kept what ',
    'Reload pass done — 3 record(s) left in place of a load recorded before loads kept what they ' +
      'created: it may have linked them',
    ['leftInPlace'],
  ],
  [
    LOADER,
    'kept, the platform does not delete them: ',
    'Reload pass done — kept, the platform does not delete them: Quote (2)',
    ['keptByPlatform'],
  ],
  [
    LOADER,
    'kept, as records of an object it deactivates hang from them: ',
    'Reload pass done — kept, as records of an object it deactivates hang from them: Quote (2)',
    ['keptUnderDeactivated'],
  ],
  [
    'modules/frozendataset/keyedLookup.ts',
    'records share an identity key the target holds fewer records of: ',
    'Reference data: 12 reused — Product2: 4 records share an identity key the target holds fewer ' +
      'records of: 3 inserted',
    ['sharedKey'],
  ],
  [
    'modules/forge/neverSent.ts',
    'of them never sent`',
    'Failed all OrderItem records: 300 failed, 100 of them never sent',
    ['neverSent'],
  ],
  [
    LOADER,
    'left unset`',
    'Pass 2: 1 resolved, 0 unresolved, 1 synced quote left unset',
    ['quotesUnset'],
  ],
];

/** Lines a load sends whose words are written elsewhere than where it sends them, and where. */
const WRITTEN_ELSEWHERE: Readonly<Record<string, string>> = {
  'since.said': 'datasetSince.ts, two lines above',
  message: 'the second pass: links, then statuses',
  '`${message}${leftOutNote}`': 'the second pass, of a dataset with fields left out',
  '`${first.message}${keptBack}${first.notes}${why}`': 'the inserts of the object, told first',
  '`${did}${keptBackByTheCancel(notDone, done)}${notes}`': 'the purge and the placeholders',
  '`${did}${keptBackByTheFailure(notDone, done)}${notes}` + ` — ${extractErrorMessage(failedOn.cause)}`':
    'the purge and the placeholders, stopped by a failure',
  '`${notDone} — ${extractErrorMessage(cause)}`': 'the callers of endOfACheck, each read here',
};

/** Every line of a load or a verification the Frozen page is sent, as the source writes it. */
function linesSent(): Array<[file: string, line: string]> {
  const files = [
    `${HANDLERS}/FrozenDatasetHandler.ts`,
    ...readdirSync(path.join(SRC, FROZEN))
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => `${FROZEN}/${name}`),
  ];
  return files.flatMap((file) => {
    const source = ts.createSourceFile(
      file,
      readFileSync(path.join(SRC, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const sent: Array<[string, string]> = [];
    const visit = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node)) {
        const held = new Map(
          node.properties.map((property) => [property.name?.getText(source), property]),
        );
        const message = held.get('message');
        if (held.has('phase') && message) {
          const line = ts.isPropertyAssignment(message) ? message.initializer : message;
          sent.push([file, line.getText(source).replace(/\s+/g, ' ')]);
        }
      }
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'endOfACheck') {
        sent.push([file, node.arguments[2].getText(source)]);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return sent;
  });
}

const keysOf = (text: string): string[] | undefined =>
  runOperationWords(text)?.parts?.map(({ key }) => key);

describe('what the runs of the modules and their steps say', () => {
  it.each(LINES)(
    '%s writes %s, which Live Operations says in its own words',
    (file, source, text, key) => {
      expect(readFileSync(path.join(SRC, file), 'utf8')).toContain(source);
      expect(runOperationWords(text)?.key).toBe(`monitor.liveOps.${key}`);
    },
  );

  it.each(PARTS)(
    '%s writes %s, which Live Operations says after the first words of the line',
    (file, source, text, parts) => {
      expect(readFileSync(path.join(SRC, file), 'utf8')).toContain(source);
      expect(keysOf(text)).toEqual(parts.map((part) => `monitor.liveOps.part.${part}`));
    },
  );

  it('leave no line of a Frozen load, or of its verification, without the panel’s words', () => {
    const sent = linesSent();
    expect(sent.length).toBeGreaterThan(40);
    const unworded = sent.filter(
      ([, line]) =>
        !(line in WRITTEN_ELSEWHERE) && !LINES.some(([, source]) => line.includes(source)),
    );
    expect(unworded).toEqual([]);
    expect(
      Object.keys(WRITTEN_ELSEWHERE).filter((line) => !sent.some(([, each]) => each === line)),
    ).toEqual([]);
  });

  it('leave the panel no wording that nothing writes any more', () => {
    const said = new Set([
      ...LINES.map(([, , , key]) => `monitor.liveOps.${key}`),
      ...NOTES_WRITTEN.flatMap(([, parts]) => parts.map(keyOfPart)),
      ...PARTS.flatMap(([, , , parts]) => parts.map((part) => `monitor.liveOps.part.${part}`)),
    ]);
    expect([...said].sort()).toEqual([...runLineKeys()].sort());
    expect(runOperationKeys().filter((key) => !said.has(key))).toEqual([]);
  });
});
