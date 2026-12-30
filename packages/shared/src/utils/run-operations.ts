/**
 * What the runs of every module but Sync's are called in Live Operations, and
 * the step each is at, told by what they say: see `sync-operations.ts`.
 *
 * The run writes them in English, for the log and the audit trail too. Each is
 * recognized here word for word, so one changed where it is written is changed
 * here with it: `runWords.test.ts`, in the extension, reads both.
 */

import { PRICES_SWAPPED } from './run-line-notes.js';
import { runLinePartKeys, runLineParts, runLinePartWordings } from './run-line-parts.js';
import {
  countOf,
  NUMBERS,
  wording,
  wordsIn,
  type SyncNoteWords,
  type Wording,
} from './wordings.js';

/** What a line opens on, alone or before what else it says. */
const opening = (key: string, said: string): Wording[] => [
  wording(key, said),
  wording(key, `${said}{{why}}`),
];

const RUNS: readonly Wording[] = [
  wording('monitor.liveOps.seed.scenario', 'Seed of the scenario {{label}}'),
  wording('monitor.liveOps.seed.run', 'Seed data generation'),
  wording('monitor.liveOps.seed.pipeline', 'Pipeline seed of {{label}}'),
  wording('monitor.liveOps.seed.removal', 'Deleting {{count}} record(s) a Seed run created'),
  wording('monitor.liveOps.clone.run', 'Clone {{count}} object(s)'),
  wording('monitor.liveOps.csv.run', 'CSV import {{count}} record(s) into {{apiName}}'),
  wording('monitor.liveOps.autopilot.run', 'Autopilot run'),
  wording('monitor.liveOps.frozen.selection', 'Coverage-matrix selection'),
  wording('monitor.liveOps.frozen.replay', "Replaying checkpoint '{{name}}'"),
  wording('monitor.liveOps.frozen.pilot', 'Pilot load (one root folder)'),
  wording('monitor.liveOps.frozen.load', 'Loading frozen dataset'),
  wording('monitor.liveOps.frozen.removal', 'Deleting {{count}} record(s) a Frozen load created'),
  wording(
    'monitor.liveOps.frozen.sweep',
    "Deleting what the target's automation made for a Frozen load",
  ),
  wording('monitor.liveOps.forge.simulation', 'Simulating forge operation'),
  wording('monitor.liveOps.forge.run', 'Executing forge operation'),
  wording('monitor.liveOps.forge.rehearsal', 'Rehearsing a forge run'),
  wording('monitor.liveOps.forge.removal', 'Deleting {{count}} record(s) a Forge run created'),
  wording(
    'monitor.liveOps.forge.sweep',
    'Deleting what the target’s automation created during a Forge run',
  ),
  wording(
    'monitor.liveOps.forge.sets',
    'Deleting the duplicate record sets a Forge run’s records went in',
  ),
  wording(
    'monitor.liveOps.forge.emptying',
    'Emptying again what a Forge run filled of {{count}} relation(s)',
  ),
  wording(
    'monitor.liveOps.checkpoint.first',
    'Checkpoint first: taking a checkpoint of {{label}} before the run',
  ),
  wording(
    'monitor.liveOps.checkpoint.pipeline',
    "Pipeline '{{pipeline}}': taking a checkpoint of {{label}}",
  ),
  wording(
    'monitor.liveOps.checkpoint.pipelineRewind',
    "Pipeline '{{pipeline}}': rewinding {{label}} to '{{name}}'",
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
    'monitor.liveOps.dataops.step.backingUpSlice',
    'Backing up {{apiName}} slice {{at}} of about {{number}}',
  ),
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
    'Restored {{apiName}} slice {{at}} ({{done}}/{{of}}, {{why}})',
  ),
  wording('monitor.liveOps.dataops.step.restored', 'Restored {{apiName}} ({{done}}/{{of}})'),
  wording(
    'monitor.liveOps.dataops.step.restored',
    'Restored {{apiName}} ({{done}}/{{of}}, {{why}})',
  ),
  wording(
    'monitor.liveOps.dataops.step.maskedSlice',
    'Anonymized {{apiName}} slice {{at}} of about {{number}} ({{done}}/{{of}})',
  ),
  wording(
    'monitor.liveOps.dataops.step.maskedSliceAlone',
    'Anonymized {{apiName}} slice {{at}} ({{done}}/{{of}})',
  ),
  wording('monitor.liveOps.dataops.step.masked', 'Anonymized {{apiName}} ({{done}}/{{of}})'),

  // A Frozen load's, by its phase as it begins one, then by what the phase came to: before a
  // checkpoint's, which checks an org by whatever name it bears.
  wording('monitor.liveOps.frozen.phase.guards', 'Running the safety checks'),
  wording('monitor.liveOps.frozen.step.guardsPassed', 'Safety checks passed'),
  wording('monitor.liveOps.frozen.step.guardsNotPassed', 'Safety checks not passed{{why}}'),
  wording('monitor.liveOps.frozen.phase.mapping', 'Reading the mapping of earlier loads'),
  wording('monitor.liveOps.frozen.step.mappingRead', 'Mapping read: {{done}} earlier load(s)'),
  wording('monitor.liveOps.frozen.step.mappingNotRead', 'Mapping not read, nothing written{{why}}'),
  wording('monitor.liveOps.frozen.phase.pilot', 'Selecting the root folder'),
  wording('monitor.liveOps.frozen.step.rootSelected', 'Root folder selected: {{done}} record(s)'),
  wording('monitor.liveOps.frozen.step.rootNotSelected', 'Root folder not selected{{why}}'),
  wording('monitor.liveOps.frozen.phase.reload', 'Reusing reference data'),
  ...opening('monitor.liveOps.frozen.step.referenceReused', 'Reference data: {{done}} reused'),
  wording('monitor.liveOps.frozen.step.referenceNotReused', 'Reference data not reused{{why}}'),
  wording('monitor.liveOps.frozen.phase.reload', 'Deleting what earlier loads created'),
  ...opening(
    'monitor.liveOps.frozen.step.purged',
    'Purge: {{done}} deleted, {{number}} deactivated, {{failed}} failed',
  ),
  ...opening('monitor.liveOps.frozen.step.reloaded', 'Reload pass done'),
  wording(
    'monitor.liveOps.frozen.phase.catalog',
    'Looking up the catalog the target already holds',
  ),
  wording('monitor.liveOps.frozen.phase.catalog', 'Catalog looked up: {{why}}'),
  wording('monitor.liveOps.frozen.step.catalogNotRead', 'Catalog not looked up{{why}}'),
  wording('monitor.liveOps.frozen.phase.align', 'Resolving record types'),
  ...opening('monitor.liveOps.frozen.step.aligned', 'Schema aligned'),
  wording('monitor.liveOps.frozen.step.notAligned', 'Schema not aligned{{why}}'),
  wording('monitor.liveOps.frozen.phase.placeholders', 'Checking required fields'),
  wording('monitor.liveOps.frozen.step.requiredChecked', 'Required fields checked'),
  wording('monitor.liveOps.frozen.step.requiredNotCovered', 'Required fields not covered{{why}}'),
  wording('monitor.liveOps.frozen.phase.placeholders', 'Creating placeholders'),
  ...opening('monitor.liveOps.frozen.step.placeholdersCreated', 'Placeholders: {{done}} created'),
  wording('monitor.liveOps.sync.inserting', 'Inserting {{apiName}}'),
  ...opening(
    'monitor.liveOps.frozen.step.inserted',
    '{{apiName}}: {{done}} inserted, {{number}} reused, {{at}} duplicates skipped, {{failed}} failed',
  ),
  wording('monitor.liveOps.frozen.phase.pass2', 'Patching cycle FKs'),
  ...opening(
    'monitor.liveOps.frozen.step.links',
    'Pass 2: {{done}} resolved, {{failed}} unresolved',
  ),
  ...opening(
    'monitor.liveOps.frozen.step.statuses',
    'Statuses: {{done}} applied, {{failed}} refused',
  ),
  wording(
    'monitor.liveOps.frozen.step.personContacts',
    'Person contacts: {{done}} linked to the contact the platform wrote with their account, ' +
      '{{number}} sent as contacts of their own, {{failed}} not linked',
  ),
  wording(
    'monitor.liveOps.frozen.step.personContactsNotLinked',
    "{{apiName}}: person accounts' contacts not linked{{why}}",
  ),
  wording('monitor.liveOps.frozen.phase.persist', 'Persisting mapping and contract'),
  wording('monitor.liveOps.frozen.phase.persist', 'Sas artifacts written'),
  wording('monitor.liveOps.frozen.step.loaded', 'Load [completed|success]'),
  wording('monitor.liveOps.frozen.step.loadedWithErrors', 'Load completed-with-errors'),
  wording('monitor.liveOps.frozen.step.loadedInPart', 'Load partial'),
  wording('monitor.liveOps.frozen.step.notLoaded', 'Load [failed|failure]'),
  // The check of a load by its counting contract, twice the same.
  wording('monitor.liveOps.frozen.phase.verify', 'Measuring org state'),
  ...(
    [
      ['monitor.liveOps.frozen.step.verified', 'passed'],
      ['monitor.liveOps.frozen.step.notFullyVerified', 'not fully checked'],
      ['monitor.liveOps.frozen.step.verifiedInPart', 'partial'],
      ['monitor.liveOps.frozen.step.notVerified', 'failed'],
      ['monitor.liveOps.frozen.step.verifiedUnstable', 'unstable'],
    ] as const
  ).flatMap(([key, verdict]) =>
    opening(key, `Post-load verification: ${verdict} ({{number}} measurement(s))`),
  ),
  wording(
    'monitor.liveOps.frozen.step.extractedSince',
    'The dataset was extracted again since this load: the load is verified by its counting ' +
      'contract alone, its presence keys and person accounts are not checked, and the new ' +
      "dataset's manifest is left as it is. Load the new dataset to verify it.",
  ),
  wording(
    'monitor.liveOps.frozen.step.datasetGone',
    'The dataset this load wrote is no longer in its folder — an extraction started there since ' +
      'did not end, or the dataset was moved: the load is verified by its counting contract ' +
      'alone, and its presence keys and person accounts are not checked.',
  ),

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
    'Inserting {{done}} {{apiName}} records in {{number}} batch(es)...',
  ),
  wording('monitor.liveOps.forge.step.batch', 'batch {{at}}/{{of}} — {{done}}/{{number}} records'),
  wording(
    'monitor.liveOps.forge.step.ruledAgain',
    'Sending {{done}} {{apiName}} [record|records] a duplicate rule refused again, each on its ' +
      'own, to learn the record it matched...',
  ),
  wording(
    'monitor.liveOps.forge.step.withoutFields',
    'Writing {{done}} {{apiName}} [record|records] again without the fields {{why}}',
  ),
  wording(
    'monitor.liveOps.forge.step.heldUnread',
    'Which {{apiName}} records the target already holds could not be read ({{refusal}}): its ' +
      'rows go as read, and the target may refuse those it holds',
  ),
  wording(
    'monitor.liveOps.forge.step.heldUnreadNotGiven',
    'Which {{apiName}} records the target already holds could not be read ({{refusal}}): its ' +
      'rows go without the values given in place of theirs, so as to write over none, and the ' +
      'target may refuse those it creates',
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
  wording(
    'monitor.liveOps.forge.step.onceAccount',
    '[Completed|Simulated] {{apiName}} once their contact has its account: {{why}}',
  ),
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
    'monitor.liveOps.forge.step.prices.added',
    'Added {{done}} standard price book [entry|entries] the custom prices depend on',
  ),
  ...PRICES_SWAPPED,
  wording(
    'monitor.liveOps.forge.step.drafts',
    'Set {{done}} {{parent}} [record|records] back to {{status}} to write {{apiName}} under ' +
      '[it|them]',
  ),
  wording(
    'monitor.liveOps.forge.step.statuses',
    'Restored the status of {{done}}/{{of}} {{apiName}} records written as drafts',
  ),
  wording(
    'monitor.liveOps.forge.step.statuses',
    'Restored the status of {{done}}/{{of}} {{apiName}} records written as drafts; {{why}}',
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
  ...opening(
    'monitor.liveOps.forge.step.allFailed',
    'Failed all {{apiName}} records: {{failed}} failed',
  ),
  ...opening(
    'monitor.liveOps.forge.step.noneSent',
    'Sent no {{apiName}} record: {{failed}} not sent',
  ),
  wording(
    'monitor.liveOps.forge.step.mostFailed',
    '{{done}}/{{of}} {{apiName}} records failed (>50%){{why}}',
  ),
  wording('monitor.liveOps.forge.step.stopped', 'Stopped {{apiName}} after their task: {{why}}'),
  wording(
    'monitor.liveOps.forge.step.stopped',
    'Stopped {{apiName}} once their contact has its account: {{why}}',
  ),
  wording('monitor.liveOps.forge.step.stopped', 'Stopped {{apiName}}: {{why}}'),
  ...opening(
    'monitor.liveOps.forge.step.waitingForTask',
    '{{apiName}}: {{done}} on a case waiting for [its task|their tasks]',
  ),
  wording(
    'monitor.liveOps.forge.step.waiting',
    'waiting {{label}}: a call never reached the target ({{refusal}}). Sent again in ' +
      '{{number}} s ({{at}} of {{of}}).',
  ),
  wording(
    'monitor.liveOps.forge.step.waitingAfterUpdate',
    'waiting {{label}}: the answer to an update was lost ({{refusal}}). Sent again in ' +
      '{{number}} s ({{at}} of {{of}}).',
  ),
  wording(
    'monitor.liveOps.forge.step.waitingAfterCall',
    'waiting {{label}}: the answer to a call was lost ({{refusal}}). Sent again in ' +
      '{{number}} s ({{at}} of {{of}}).',
  ),
];

const OPERATIONS: readonly Wording[] = [...RUNS, ...STEPS];

/** What a line under the name of an object is said by, before its own words. */
const OF_AN_OBJECT = 'monitor.liveOps.part.ofAnObject';

/**
 * The keys a line may say more under than their words do: its counts, its
 * notes, why. A panel in English shows the line itself.
 */
const PARTLY: ReadonlySet<string> = new Set(
  OPERATIONS.filter(
    ({ keys: [key], said }) =>
      said.includes('{{why}}') || key.startsWith('monitor.liveOps.frozen.phase'),
  ).flatMap(({ keys }) => keys),
);

/** What a run or its step says, and what the line says after those words. */
export interface RunOperationWords {
  key: string;
  /** What the words hold: its counts as numbers, for the panel to write as its language does. */
  params: Record<string, string | number>;
  /** The words alone leave part of the line out. */
  partly?: true;
  /** What the line says after them: its counts, then its notes. */
  parts?: RunOperationPart[];
  /** Its end no wording recognizes, as the run wrote it: an org's own message, a rare note. */
  asWritten?: string;
}

/** One thing a line says after its first words. */
export type RunOperationPart = Pick<RunOperationWords, 'key' | 'params'>;

/** A sentence with its counts as numbers. */
function counted({ key, params }: SyncNoteWords): RunOperationPart {
  return {
    key,
    params: Object.fromEntries(
      Object.entries(params).map(([name, value]): [string, string | number] => [
        name,
        NUMBERS.has(name) ? countOf(String(value)) : String(value),
      ]),
    ),
  };
}

/**
 * What a run, or the step it is at, is called, for a panel to say it in its
 * own language.
 *
 * @param text - The words as the run wrote them.
 * @returns What they say, or nothing for words no wording recognizes.
 */
export function runOperationWords(text: string): RunOperationWords | undefined {
  return wordsOfALine(text) ?? wordsUnderItsObject(text);
}

/** A line of its own words under the name of an object, `ContentVersion: Copying files: …`. */
const UNDER_ITS_OBJECT = /^(\w+): (.+)$/s;

/** What such a line says: another line's words, or notes. One neither knows is no line of a run. */
function wordsUnderItsObject(text: string): RunOperationWords | undefined {
  const [, apiName, rest] = UNDER_ITS_OBJECT.exec(text) ?? [];
  if (rest === undefined) return undefined;
  const line = wordsOfALine(rest);
  const notes = line ? undefined : runLineParts(rest);
  const parts = line
    ? [{ key: line.key, params: line.params }, ...(line.parts ?? [])]
    : (notes?.parts ?? []).map(counted);
  if (parts.length === 0) return undefined;
  const asWritten = line ? line.asWritten : notes?.asWritten;
  return {
    key: OF_AN_OBJECT,
    params: { apiName },
    partly: true,
    parts,
    ...(asWritten === undefined ? {} : { asWritten }),
  };
}

function wordsOfALine(text: string): RunOperationWords | undefined {
  // Brackets in a wording hold a choice of words: a line's own mark is read bare.
  const said = wordsIn(text.replace(/^\[([\w-]+)\] /, '$1 '), OPERATIONS);
  if (said?.length !== 1) return undefined;
  const { why, ...params } = said[0].params;
  const words: RunOperationWords = counted({ key: said[0].key, params });
  if (PARTLY.has(words.key)) words.partly = true;
  if (typeof why !== 'string') return words;
  const { parts, asWritten } = runLineParts(why);
  if (parts.length > 0) words.parts = parts.map(counted);
  if (asWritten !== undefined) words.asWritten = asWritten;
  return words;
}

/** The keys the panel must hold words under: what a run and its steps may be said by. */
export function runOperationKeys(): string[] {
  return [...new Set([...OPERATIONS.flatMap(({ keys }) => keys), OF_AN_OBJECT])].sort();
}

/** Those, and the keys of the parts of a line. */
export function runLineKeys(): string[] {
  return [...new Set([...runOperationKeys(), ...runLinePartKeys()])];
}

/** The words a run, its steps and the parts of a line are recognized by: see {@link runLinePartWordings}. */
export function runLineWordings(): string[] {
  return [...OPERATIONS.map(({ said }) => said), ...runLinePartWordings()];
}
