/**
 * What a Sync calls its runs and the step each is at, told by what they say.
 *
 * The run writes them in English, for the log and the audit trail as much as
 * for Live Operations, which drew them as they came in every language. Each is
 * recognized here as a note of its simulation is (`syncNoteWords`). A
 * Seed names its jobs and its checkpoint in the same words, and is told so too.
 */

import { wording, wordsIn, type SyncNoteWords, type Wording } from './wordings.js';

const RECORDS_AND_FILES = '[Deleting|Removing] {{count}} record(s) and file(s) a Sync run created';

const OPERATIONS: readonly Wording[] = [
  // What a run is.
  wording('monitor.liveOps.sync.run', 'Sync {{count}} object(s)'),
  wording('monitor.liveOps.sync.scheduled', 'Scheduled sync of {{count}} object(s)'),
  wording('monitor.liveOps.sync.pipeline', 'Pipeline sync of {{count}} object(s)'),
  wording(
    'monitor.liveOps.sync.simulation',
    'Simulation of a sync of {{count}} object(s), writing nothing',
  ),
  wording(
    'monitor.liveOps.sync.pipelineSimulation',
    'Pipeline simulation of a sync of {{count}} object(s), writing nothing',
  ),
  wording('monitor.liveOps.sync.removal', RECORDS_AND_FILES),
  wording(
    'monitor.liveOps.sync.removalBack',
    `${RECORDS_AND_FILES}, and giving {{back}} record(s) it wrote over or deleted their values ` +
      'back',
  ),

  // The step it is at.
  wording('monitor.liveOps.sync.checkpoint', 'Taking the checkpoint first ({{done}}%)'),
  wording('monitor.liveOps.sync.simulating', 'Simulating {{apiName}}'),
  wording('monitor.liveOps.sync.inserting', '[Bulk|Streaming] insert {{apiName}}'),
  wording('monitor.liveOps.sync.updating', '[Bulk|Streaming] update {{apiName}}'),
  wording('monitor.liveOps.sync.upserting', '[Bulk|Streaming] upsert {{apiName}}'),
  wording('monitor.liveOps.sync.deleting', '[Bulk|Streaming] delete {{apiName}}'),
  wording(
    'monitor.liveOps.sync.ruledAgain',
    'Sending again rows a duplicate rule refused, {{apiName}}',
  ),
  wording(
    'monitor.liveOps.sync.copyingFile',
    '{{apiName}}: Copying file {{at}} of {{of}} ({{size}})',
  ),
  wording(
    'monitor.liveOps.sync.copyingAttachment',
    '{{apiName}}: Copying attachment {{at}} of {{of}} ({{size}})',
  ),
];

/**
 * What a run or the step it is at is called, for a panel to say it in its own
 * language.
 *
 * @param text - The words as the run wrote them.
 * @returns What they say, or nothing for words no wording recognizes.
 */
export function syncOperationWords(text: string): SyncNoteWords | undefined {
  const said = wordsIn(text, OPERATIONS);
  return said?.length === 1 ? said[0] : undefined;
}

/** The keys the panel must hold words under: what a run and its steps may be said by. */
export function syncOperationKeys(): string[] {
  return OPERATIONS.flatMap(({ keys }) => keys).sort();
}

/** The words a Sync and its steps are recognized by, for the test that holds the lines written to them. */
export function syncOperationWordings(): string[] {
  return OPERATIONS.map(({ said }) => said);
}
