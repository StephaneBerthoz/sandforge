import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { runOperationKeys, runOperationWords } from '@sandforge/shared';

const SRC = path.join(__dirname, '..', '..');
const HANDLERS = 'bridge/handlers';
const FORGE = 'modules/forge';
const STAGES = 'modules/forge/stages';
const LOADER = 'modules/frozendataset/FrozenDatasetLoader.ts';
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
    'Removing 4 record(s) a Seed run created',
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
    'Removing 9 record(s) a Frozen load created',
    'frozen.removal',
  ],
  [
    `${HANDLERS}/FrozenDatasetHandler.ts`,
    `"Sweeping what the target's automation made for a Frozen load"`,
    "Sweeping what the target's automation made for a Frozen load",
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
    `${HANDLERS}/ForgeHandler.ts`,
    'record(s) a Forge run created`',
    'Removing 7 record(s) a Forge run created',
    'forge.removal',
  ],
  [
    `${HANDLERS}/ForgeHandler.ts`,
    "'Removing the duplicate record sets a Forge run’s records went in'",
    'Removing the duplicate record sets a Forge run’s records went in',
    'forge.sets',
  ],
  [
    `${HANDLERS}/ForgeHandler.ts`,
    "'Sweeping what the target’s automation created during a Forge run'",
    'Sweeping what the target’s automation created during a Forge run',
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
  [LOADER, "'Safety checks passed'", 'Safety checks passed', 'frozen.phase.guards'],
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
  [LOADER, '`Mapping read: ${', 'Mapping read: 2 earlier load(s)', 'frozen.phase.mapping'],
  [LOADER, "'Selecting the root folder'", 'Selecting the root folder', 'frozen.phase.pilot'],
  [LOADER, '`Root folder selected: ${', 'Root folder selected: 12 record(s)', 'frozen.phase.pilot'],
  [LOADER, "'Reusing reference data'", 'Reusing reference data', 'frozen.phase.reload'],
  [LOADER, '`Reference data: ${', 'Reference data: 12 reused', 'frozen.phase.reload'],
  [
    LOADER,
    "'Purging what earlier loads created'",
    'Purging what earlier loads created',
    'frozen.phase.reload',
  ],
  [LOADER, '`Purge: ${', 'Purge: 3 deleted, 0 deactivated, 1 failed', 'frozen.phase.reload'],
  [LOADER, '`Reload pass done${', 'Reload pass done', 'frozen.phase.reload'],
  [
    LOADER,
    "'Looking up the catalog the target already holds'",
    'Looking up the catalog the target already holds',
    'frozen.phase.catalog',
  ],
  [
    LOADER,
    '`Catalog looked up: ${',
    'Catalog looked up: Product2 4 reused; Pricebook2 1 reused',
    'frozen.phase.catalog',
  ],
  [LOADER, "'Resolving record types'", 'Resolving record types', 'frozen.phase.align'],
  [
    LOADER,
    '`Schema aligned${',
    'Schema aligned — 2 field(s) left out; 1 picklist value replaced',
    'frozen.phase.align',
  ],
  [LOADER, "'Checking required fields'", 'Checking required fields', 'frozen.phase.placeholders'],
  [LOADER, "'Required fields checked'", 'Required fields checked', 'frozen.phase.placeholders'],
  [LOADER, "'Creating placeholders'", 'Creating placeholders', 'frozen.phase.placeholders'],
  [LOADER, '`Placeholders: ${', 'Placeholders: 2 created', 'frozen.phase.placeholders'],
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
  [LOADER, '`Pass 2: ${', 'Pass 2: 1 resolved, 0 unresolved', 'frozen.phase.pass2'],
  [LOADER, '`Statuses: ${', 'Statuses: 3 applied, 0 refused', 'frozen.phase.pass2'],
  [
    LOADER,
    '`Person contacts: ${',
    'Person contacts: 2 linked to the contact the platform wrote with their account, 0 not linked',
    'frozen.phase.personcontact',
  ],
  [
    LOADER,
    "person accounts' contacts not linked — ${",
    "Account: person accounts' contacts not linked — INVALID_SESSION_ID",
    'frozen.phase.personcontact',
  ],
  [
    LOADER,
    "'Persisting mapping and contract'",
    'Persisting mapping and contract',
    'frozen.phase.persist',
  ],
  [LOADER, "'Sas artifacts written'", 'Sas artifacts written', 'frozen.phase.persist'],
  [LOADER, '`Load ${report.status}`', 'Load success', 'frozen.phase.done'],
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
    'sync.ruledAgain',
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
    `${FORGE}/ForgeExecutor.ts`,
    "'Simulated' : 'Completed'",
    'Completed Account: 38 succeeded, 1 linked to a record the target holds, 0 failed',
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
    'forge.step.prices',
  ],
  [
    `${STAGES}/PriceCurrencies.ts`,
    '"price(s) in a currency the target does not hold active replaced by',
    "3 GBP → EUR: price(s) in a currency the target does not hold active replaced by the source's " +
      'own price in the currency written, for the same product and price book',
    'forge.step.currencies',
  ],
  [
    `${STAGES}/PriceCurrencies.ts`,
    "'no price in the currency written in the source",
    '3 GBP → EUR: no price in the currency written in the source for the same product and price ' +
      "book, written in it at the amount converted at the source's rates",
    'forge.step.currencies',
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
    `${FORGE}/ForgeExecutor.ts`,
    '`Failed all ${node.objectApiName} records: `',
    'Failed all Contact records: 4 failed',
    'forge.step.failed',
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
    `${FORGE}/unreachedCalls.ts`,
    '`[waiting] ${what}: ',
    '[waiting] Contact: a call never reached the target (UAT could not be reached). Sent again in 5 s (1 of 6).',
    'forge.step.waiting',
  ],
];

const LINES = [...RUNS, ...STEPS];

describe('what the runs of the modules and their steps say', () => {
  it.each(LINES)(
    '%s writes %s, which Live Operations says in its own words',
    (file, written, text, key) => {
      expect(readFileSync(path.join(SRC, file), 'utf8')).toContain(written);
      expect(runOperationWords(text)?.key).toBe(`monitor.liveOps.${key}`);
    },
  );

  it('leave the panel no wording that nothing writes any more', () => {
    const said = new Set(LINES.map(([, , , key]) => `monitor.liveOps.${key}`));
    expect([...said].sort()).toEqual(runOperationKeys());
  });
});
