/**
 * What the runs of every module but Sync's are called in Live Operations, and
 * the step each is at, told by what they say: see `sync-operations.ts`.
 *
 * The run writes them in English, for the log and the audit trail too. Each is
 * recognized here word for word, so one changed where it is written is changed
 * here with it: `runWords.test.ts`, in the extension, reads both.
 */

import { countOf, NUMBERS, wording, wordsIn, type Wording } from './wordings.js';

const RUNS: readonly Wording[] = [
  wording('monitor.liveOps.seed.scenario', 'Seed of the scenario {{label}}'),
  wording('monitor.liveOps.seed.run', 'Seed data generation'),
  wording('monitor.liveOps.seed.pipeline', 'Pipeline seed of {{label}}'),
  wording('monitor.liveOps.seed.removal', 'Removing {{count}} record(s) a Seed run created'),
  wording('monitor.liveOps.clone.run', 'Clone {{count}} object(s)'),
  wording('monitor.liveOps.csv.run', 'CSV import {{count}} record(s) into {{apiName}}'),
  wording('monitor.liveOps.autopilot.run', 'Autopilot run'),
  wording('monitor.liveOps.frozen.selection', 'Coverage-matrix selection'),
  wording('monitor.liveOps.frozen.replay', "Replaying checkpoint '{{name}}'"),
  wording('monitor.liveOps.frozen.pilot', 'Pilot load (one root folder)'),
  wording('monitor.liveOps.frozen.load', 'Loading frozen dataset'),
  wording('monitor.liveOps.frozen.removal', 'Removing {{count}} record(s) a Frozen load created'),
  wording(
    'monitor.liveOps.frozen.sweep',
    "Sweeping what the target's automation made for a Frozen load",
  ),
  wording('monitor.liveOps.forge.simulation', 'Simulating forge operation'),
  wording('monitor.liveOps.forge.run', 'Executing forge operation'),
  wording('monitor.liveOps.forge.rehearsal', 'Rehearsing a forge run'),
  wording('monitor.liveOps.forge.removal', 'Removing {{count}} record(s) a Forge run created'),
  wording(
    'monitor.liveOps.forge.sweep',
    'Sweeping what the target’s automation created during a Forge run',
  ),
  wording(
    'monitor.liveOps.forge.sets',
    'Removing the duplicate record sets a Forge run’s records went in',
  ),
  wording(
    'monitor.liveOps.checkpoint.first',
    'Checkpoint first: taking a checkpoint of {{label}} before the run',
  ),
  wording(
    'monitor.liveOps.checkpoint.pipeline',
    "Pipeline '{{pipeline}}': taking a checkpoint of {{label}}",
  ),
  wording('monitor.liveOps.checkpoint.take', 'Taking a checkpoint of {{label}}'),
  wording('monitor.liveOps.checkpoint.undo', "Undoing the rewind of {{label}} to '{{name}}'"),
  wording('monitor.liveOps.checkpoint.rewind', "Rewinding {{label}} to '{{name}}'"),
  wording('monitor.liveOps.dataops.backupInSlices', 'Backup {{count}} object(s) in slices'),
  wording('monitor.liveOps.dataops.backup', 'Backup {{count}} object(s)'),
  wording('monitor.liveOps.dataops.restore', 'Rollback {{count}} object(s)'),
  wording('monitor.liveOps.dataops.masking', 'Anonymizing with {{label}}'),
  wording('monitor.liveOps.dataops.pipelineMasking', 'Pipeline anonymization with {{label}}'),
  wording('monitor.liveOps.dataops.cleanup', 'Delete {{count}} {{apiName}} record(s): {{why}}'),
  wording('monitor.liveOps.dataops.erasure', 'Erase {{count}} record(s) of a subject request'),
  wording('monitor.liveOps.dataops.emptyingUndo', 'Undoing the emptying {{run}}'),
  wording('monitor.liveOps.dataops.emptyingResumed', 'Taking up the emptying {{run}}'),
  wording('monitor.liveOps.dataops.emptying', 'Emptying {{count}} object(s) of {{label}}'),
  wording('monitor.liveOps.automation.simulation', 'Pipeline simulation: {{label}}'),
  wording('monitor.liveOps.automation.run', 'Pipeline: {{label}}'),
];

const STEPS: readonly Wording[] = [
  // A pipeline's, then a cleanup's, an erasure's, an emptying's.
  wording('monitor.liveOps.automation.step.completed', 'Step: {{label}} (completed)'),
  wording('monitor.liveOps.automation.step.failed', 'Step: {{label}} (failed)'),
  wording('monitor.liveOps.automation.step.skipped', 'Step: {{label}} (skipped)'),
  wording('monitor.liveOps.automation.step.stopped', 'Step: {{label}} (stopped)'),
  wording('monitor.liveOps.dataops.step.removed', '{{apiName}}: {{done}} done, {{failed}} refused'),
  wording('monitor.liveOps.dataops.step.settled', '{{apiName}}: {{done}} of about {{of}} settled'),
  wording('monitor.liveOps.dataops.step.broughtBack', '{{apiName}}: {{done}} brought back'),
  // A backup's, a restore's and a masking's.
  wording('monitor.liveOps.dataops.step.read', 'Reading {{apiName}} ({{done}} of {{of}} records)'),
  wording('monitor.liveOps.dataops.step.kept', 'Exported {{apiName}} ({{done}} records)'),
  wording(
    'monitor.liveOps.dataops.step.keptSlice',
    'Backed up {{apiName}} slice {{at}} ({{done}} records)',
  ),
  wording(
    'monitor.liveOps.dataops.step.restoredSlice',
    'Restored {{apiName}} slice {{at}} ({{done}}/{{of}})',
  ),
  wording(
    'monitor.liveOps.dataops.step.restoredSlice',
    'Restored {{apiName}} slice {{at}} ({{done}}/{{of}}, {{_}})',
  ),
  wording('monitor.liveOps.dataops.step.restored', 'Restored {{apiName}} ({{done}}/{{of}})'),
  wording('monitor.liveOps.dataops.step.restored', 'Restored {{apiName}} ({{done}}/{{of}}, {{_}})'),
  wording(
    'monitor.liveOps.dataops.step.maskedSlice',
    'Anonymized {{apiName}} slice {{at}} of about {{number}} ({{done}}/{{of}})',
  ),
  wording(
    'monitor.liveOps.dataops.step.maskedSliceAlone',
    'Anonymized {{apiName}} slice {{at}} ({{done}}/{{of}})',
  ),
  wording('monitor.liveOps.dataops.step.masked', 'Anonymized {{apiName}} ({{done}}/{{of}})'),

  // A Frozen load's, by its phase, its line in more words than the panel says:
  // before a checkpoint's, which checks an org by whatever name it bears.
  wording('monitor.liveOps.frozen.phase.guards', 'Safety checks{{why}}'),
  wording('monitor.liveOps.frozen.phase.guards', 'Running the safety checks'),
  wording('monitor.liveOps.frozen.phase.mapping', 'Reading the mapping of earlier loads'),
  wording('monitor.liveOps.frozen.phase.mapping', 'Mapping {{why}}'),
  wording('monitor.liveOps.frozen.phase.pilot', 'Selecting the root folder'),
  wording('monitor.liveOps.frozen.phase.pilot', 'Root folder {{why}}'),
  wording('monitor.liveOps.frozen.phase.reload', 'Reusing reference data'),
  wording('monitor.liveOps.frozen.phase.reload', 'Reference data{{why}}'),
  wording('monitor.liveOps.frozen.phase.reload', 'Purging what earlier loads created'),
  wording('monitor.liveOps.frozen.phase.reload', 'Purge: {{why}}'),
  wording('monitor.liveOps.frozen.phase.reload', 'Reload pass done{{why}}'),
  wording('monitor.liveOps.frozen.phase.reload', 'Reload pass done'),
  wording(
    'monitor.liveOps.frozen.phase.catalog',
    'Looking up the catalog the target already holds',
  ),
  wording('monitor.liveOps.frozen.phase.catalog', 'Catalog {{why}}'),
  wording('monitor.liveOps.frozen.phase.align', 'Resolving record types'),
  wording('monitor.liveOps.frozen.phase.align', 'Schema aligned'),
  wording('monitor.liveOps.frozen.phase.align', 'Schema {{why}}'),
  wording('monitor.liveOps.frozen.phase.placeholders', 'Checking required fields'),
  wording('monitor.liveOps.frozen.phase.placeholders', 'Required fields {{why}}'),
  wording('monitor.liveOps.frozen.phase.placeholders', 'Creating placeholders'),
  wording('monitor.liveOps.frozen.phase.placeholders', 'Placeholders: {{why}}'),
  wording('monitor.liveOps.sync.inserting', 'Inserting {{apiName}}'),
  wording(
    'monitor.liveOps.frozen.step.inserted',
    '{{apiName}}: {{done}} inserted, {{number}} reused, {{at}} duplicates skipped, {{failed}} failed',
  ),
  wording(
    'monitor.liveOps.frozen.step.inserted',
    '{{apiName}}: {{done}} inserted, {{number}} reused, {{at}} duplicates skipped, {{failed}} failed{{why}}',
  ),
  wording('monitor.liveOps.frozen.phase.pass2', 'Patching cycle FKs'),
  wording('monitor.liveOps.frozen.phase.pass2', 'Pass 2: {{why}}'),
  wording('monitor.liveOps.frozen.phase.pass2', 'Statuses: {{why}}'),
  wording('monitor.liveOps.frozen.phase.personcontact', 'Person contacts: {{why}}'),
  wording(
    'monitor.liveOps.frozen.phase.personcontact',
    "{{_}}: person accounts' contacts not linked {{why}}",
  ),
  wording('monitor.liveOps.frozen.phase.persist', 'Persisting mapping and contract'),
  wording('monitor.liveOps.frozen.phase.persist', 'Sas artifacts written'),
  wording('monitor.liveOps.frozen.phase.done', 'Load {{status}}'),

  // A checkpoint's, as it is taken, rewound to and undone.
  wording(
    'monitor.liveOps.checkpoint.step.changed',
    'Checking what changed in {{label}} while it was read',
  ),
  wording('monitor.liveOps.checkpoint.step.checking', 'Checking {{label}}'),
  wording('monitor.liveOps.checkpoint.step.objects', 'Reading the objects of {{label}}'),
  wording('monitor.liveOps.checkpoint.step.counting', 'Counting the records of {{count}} objects'),
  wording(
    'monitor.liveOps.checkpoint.step.bin',
    'Reading the recycle bin as it was at the checkpoint',
  ),
  wording(
    'monitor.liveOps.checkpoint.step.names',
    'Reading the record types, users and queues {{label}} names',
  ),
  wording('monitor.liveOps.checkpoint.step.time', 'Reading the time on the org'),
  wording(
    'monitor.liveOps.checkpoint.step.links',
    'Reading the links of files to the records read',
  ),
  wording('monitor.liveOps.checkpoint.step.indexing', 'Indexing the snapshot'),
  wording('monitor.liveOps.checkpoint.step.indexed', 'Indexed {{apiName}}'),
  wording('monitor.liveOps.checkpoint.step.taken', "Checkpoint '{{name}}' taken"),
  wording('monitor.liveOps.checkpoint.step.rewindRead', 'Reading what the rewind did'),
  wording('monitor.liveOps.checkpoint.step.readAgain', 'Reading {{label}} again'),
  wording('monitor.liveOps.checkpoint.step.bringingBack', 'Bringing back what was deleted since'),
  wording(
    'monitor.liveOps.checkpoint.step.recreating',
    'Making again what the recycle bin no longer holds',
  ),
  wording('monitor.liveOps.checkpoint.step.givingBack', 'Giving back what was changed since'),
  wording(
    'monitor.liveOps.checkpoint.step.givingBackHeld',
    'Giving back what the deleted records held in place',
  ),
  wording(
    'monitor.liveOps.checkpoint.step.relinking',
    'Putting back the links between files and records',
  ),
  wording('monitor.liveOps.checkpoint.step.deleting', 'Deleting what was created since'),
  wording('monitor.liveOps.checkpoint.step.deletingOf', 'Deleting {{apiName}}: {{done}} / {{of}}'),
  wording(
    'monitor.liveOps.checkpoint.step.undoing',
    'Bringing back what the rewind deleted and giving back what it wrote over',
  ),
  wording(
    'monitor.liveOps.checkpoint.step.undoDeleting',
    'Sending back to the recycle bin what the rewind brought back: {{apiName}} {{done}} / {{of}}',
  ),
  wording(
    'monitor.liveOps.checkpoint.step.undoDeletingAll',
    'Sending back to the recycle bin what the rewind brought back, and deleting again what it ' +
      'made again: {{apiName}} {{done}} / {{of}}',
  ),

  // A seed's, before its first call of an object.
  wording('monitor.liveOps.sync.inserting', 'Insert {{apiName}}'),

  // A clone's, object by object, its line in more words than the panel says.
  wording('monitor.liveOps.clone.object', 'Cloning {{apiName}}'),
  wording('monitor.liveOps.forge.step.call', 'call {{at}} of {{of}}'),
  wording('monitor.liveOps.forge.step.reading', 'Querying {{apiName}} records...'),
  wording(
    'monitor.liveOps.forge.step.simulating',
    'Simulating the write of {{done}} {{apiName}} records: nothing is sent...',
  ),
  wording(
    'monitor.liveOps.forge.step.writing',
    'Inserting {{done}} {{apiName}} records in {{_}} batch(es)...',
  ),
  wording('monitor.liveOps.forge.step.batch', 'batch {{at}}/{{of}} — {{done}}/{{number}} records'),
  wording(
    'monitor.liveOps.sync.ruledAgain',
    'Sending {{_}} {{apiName}} [record|records] a duplicate rule refused again, {{why}}',
  ),
  wording(
    'monitor.liveOps.forge.step.withoutFields',
    'Writing {{done}} {{apiName}} [record|records] again without the fields {{why}}',
  ),
  wording(
    'monitor.liveOps.forge.step.heldUnread',
    'Which {{apiName}} records the target already holds could not be read ({{why}}',
  ),
  wording(
    'monitor.liveOps.forge.step.written',
    'Completed {{apiName}}: {{done}} succeeded, {{failed}} failed',
  ),
  wording(
    'monitor.liveOps.forge.step.afterTask',
    '[Completed|Simulated] {{apiName}} after their task: {{why}}',
  ),
  wording('monitor.liveOps.forge.step.afterTask', '{{apiName}} after their task: {{why}}'),
  wording('monitor.liveOps.forge.step.done', 'Completed {{apiName}}: {{why}}'),
  wording('monitor.liveOps.forge.step.simulated', 'Simulated {{apiName}}: {{why}}'),
  wording('monitor.liveOps.forge.step.simulated', 'dry-run {{apiName}}: {{why}}'),
  wording('monitor.liveOps.forge.step.page', '{{apiName}}, page {{at}}: {{why}}'),
  wording(
    'monitor.liveOps.forge.step.linked',
    'Mapped {{apiName}} via reference-data lookup: {{why}}',
  ),
  wording(
    'monitor.liveOps.forge.step.copyingFile',
    'Copying [file|attachment] {{at}} of {{of}} ({{size}})',
  ),
  wording('monitor.liveOps.forge.step.copyingOne', 'Copying [file|attachment] {{at}} ({{size}})'),
  wording(
    'monitor.liveOps.forge.step.files',
    'Copied {{done}} [file|files|attachment|attachments] of {{of}}',
  ),
  wording(
    'monitor.liveOps.forge.step.files',
    'Copied {{done}} [file|files|attachment|attachments] of {{of}}, {{why}}',
  ),
  wording('monitor.liveOps.forge.step.files', 'Copying files: {{done}} of {{of}} copied so far'),
  wording(
    'monitor.liveOps.forge.step.prices',
    'Added {{done}} standard price book [entry|entries] the custom prices depend on',
  ),
  wording('monitor.liveOps.forge.step.currencies', '{{_}}: price(s) {{why}}'),
  wording('monitor.liveOps.forge.step.currencies', '{{_}}: no price in the currency {{why}}'),
  wording(
    'monitor.liveOps.forge.step.drafts',
    'Set {{done}} {{_}} [record|records] back to {{_}} to write {{apiName}} under [it|them]',
  ),
  wording(
    'monitor.liveOps.forge.step.statuses',
    'Restored the status of {{done}}/{{of}} {{apiName}} records written as drafts',
  ),
  wording(
    'monitor.liveOps.forge.step.published',
    'Published {{done}}/{{of}} {{apiName}} articles written as drafts',
  ),
  wording('monitor.liveOps.forge.step.links', 'Pass 2 (cycle FK update): {{done}}/{{of}} resolved'),
  wording(
    'monitor.liveOps.forge.step.links',
    'Pass 2 (cycle FK update): {{done}}/{{of}} resolved; {{why}}',
  ),
  wording('monitor.liveOps.frozen.phase.pass2', 'dry-run second pass: {{why}}'),
  wording('monitor.liveOps.forge.step.skipped', 'Skipped {{apiName}} {{why}}'),
  wording('monitor.liveOps.forge.step.heldBack', 'Held back {{apiName}}, nothing written, {{why}}'),
  wording(
    'monitor.liveOps.forge.step.heldRows',
    '{{apiName}}: {{done}} [record|records] held back, as decided on the gaps',
  ),
  wording('monitor.liveOps.forge.step.failed', 'Error on {{apiName}}: {{why}}'),
  wording('monitor.liveOps.forge.step.failed', 'Failed all {{apiName}} records: {{why}}'),
  wording(
    'monitor.liveOps.forge.step.mostFailed',
    '{{done}}/{{of}} {{apiName}} records failed (>50%){{why}}',
  ),
  wording('monitor.liveOps.forge.step.stopped', 'Stopped {{apiName}} after their task: {{why}}'),
  wording('monitor.liveOps.forge.step.stopped', 'Stopped {{apiName}}: {{why}}'),
  wording('monitor.liveOps.forge.step.waiting', 'waiting {{why}}'),
];

const OPERATIONS: readonly Wording[] = [...RUNS, ...STEPS];

/**
 * The keys whose words leave out part of what the line says: its counts, its
 * notes, why. A panel in English shows the line itself.
 */
const PARTLY: ReadonlySet<string> = new Set(
  OPERATIONS.filter(
    ({ keys: [key], said }) =>
      /\{\{(?:why|_)\}\}/.test(said) || key.startsWith('monitor.liveOps.frozen.phase'),
  ).flatMap(({ keys }) => keys),
);

/** What a run or its step says, and whether the words leave part of the line out. */
export interface RunOperationWords {
  key: string;
  /** What the words hold: its counts as numbers, for the panel to write as its language does. */
  params: Record<string, string | number>;
  partly?: true;
}

/**
 * What a run, or the step it is at, is called, for a panel to say it in its
 * own language.
 *
 * @param text - The words as the run wrote them.
 * @returns What they say, or nothing for words no wording recognizes.
 */
export function runOperationWords(text: string): RunOperationWords | undefined {
  // Brackets in a wording hold a choice of words: a line's own mark is read bare.
  const said = wordsIn(text.replace(/^\[([\w-]+)\] /, '$1 '), OPERATIONS);
  if (said?.length !== 1) return undefined;
  const [{ key, params }] = said;
  const held = Object.entries(params).map(([name, value]): [string, string | number] => [
    name,
    NUMBERS.has(name) ? countOf(String(value)) : String(value),
  ]);
  return {
    key,
    params: Object.fromEntries(held),
    ...(PARTLY.has(key) ? { partly: true } : {}),
  };
}

/** The keys the panel must hold words under: what a run and its steps may be said by. */
export function runOperationKeys(): string[] {
  return [...new Set(OPERATIONS.flatMap(({ keys }) => keys))].sort();
}
