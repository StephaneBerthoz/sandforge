/**
 * Give up the masking a request names, or the one that was asked for the same
 * (`MaskingsWaiting.toGiveUp`): what the store keeps of it goes, and its
 * snapshot stays until the retention takes it. Nothing is written to the org.
 */

import type { MaskingUnanswered } from '@sandforge/shared';

import type { DataOpsVoice } from '../../modules/dataops/dataOpsAutomation.js';
import {
  notGivenUp,
  reachedItsEnd,
  waitingWays,
  type MaskingScope,
  type MaskingsWaiting,
} from '../../modules/dataops/maskingsWaiting.js';
import type { BackupSet } from '../../modules/dataops/slices/backupSet.js';
import {
  givenUpMessage,
  goesOnMessage,
  type GivenUpSaid,
} from '../../modules/dataops/stoppedRun.js';
import type { MaskingResult } from './anonymizePipeline.js';

/** Whoever asked for the giving up, as it is answered. */
export interface GiveUpReplies {
  voice?: DataOpsVoice;
  refused: (error: Error, options: { code: string }) => void;
  ended: (result: MaskingResult) => void;
}

/** What a giving up says and does through the handler. */
export interface GiveUpHost extends GivenUpSaid {
  onCommandLine: boolean;
  log: (line: string) => void;
  /** Give up a run in slices, by its set, and the call it stopped during, when one got no answer. */
  giveUpSet: (set: BackupSet, unanswered?: MaskingUnanswered) => Promise<void>;
}

/**
 * @param waiting - The maskings that stopped before their end.
 * @param asked - The org, the template, and the masking named or its request.
 */
export async function giveUpMasking(
  waiting: MaskingsWaiting,
  asked: { orgId: string; templateId: string; abandonRun?: string } & MaskingScope,
  replies: GiveUpReplies,
  host: GiveUpHost,
): Promise<void> {
  const found = waiting.toGiveUp(asked);
  if (!('given' in found)) {
    const ways = waitingWays(replies.voice, host.onCommandLine);
    const of = waiting.said.bind(waiting);
    const { message, code } = notGivenUp(found, asked, { orgName: host.orgName, ways, of });
    replies.refused(new Error(message), { code });
    return;
  }
  const refuseAs = (runId: string): void =>
    replies.refused(new Error(goesOnMessage(runId)), { code: 'BACKUP_BUSY' });
  const { set, elsewhere } = found.given;
  // One of this window is refused by the set, which holds its backups.
  if (elsewhere) return refuseAs(elsewhere.runId);
  // Read before what is kept of it goes: the org runs the call all the same.
  const unanswered = waiting.unansweredOf(found.given);
  if (set) return host.giveUpSet(set, unanswered);
  const { stopped: given, goesOn } = waiting.giveUp(found.given);
  if (!given) return refuseAs(goesOn ?? found.given.id);
  host.log(`[INFO] dataops: masking run ${given.runId ?? '(unread)'} given up`);
  replies.ended({
    templateId: found.given.templateId,
    status: 'success',
    recordsProcessed: 0,
    recordsFailed: 0,
    recordsNotMasked: 0,
    objects: [],
    message: givenUpMessage({ ...given, ended: reachedItsEnd(found.given) }, host, unanswered),
    errors: [],
    abandoned: true,
    ...(unanswered ? { unanswered } : {}),
  });
}
