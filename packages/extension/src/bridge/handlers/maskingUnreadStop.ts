/**
 * What stops a masking of recognized personal fields before its first write,
 * while the org does not say how it classifies the fields of an object it
 * masks, or, when none is named, which others hold a field it classifies:
 * asked in the window, refused where nobody is there to answer.
 */

import { orgDisplayName } from '@sandforge/shared';

import type { DataOpsVoice } from '../../modules/dataops/dataOpsAutomation.js';
import { notSaidToMasking, type MaskingNotSaid } from '../../modules/dataops/maskingUnread.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { countedOf } from './neverChangedCounts.js';
import {
  unreadClassificationStop,
  type UnreadClassificationStop,
} from './unreadClassificationStop.js';

/** Where a step's masking is accepted, whose settings accept no such object. */
const FROM_THE_PAGE = 'mask it from the DataOps page, which asks you';

/** Where a step names the one object it masks, which needs no search. */
const IN_THE_STEP = 'in the settings of the step, or mask from the DataOps page, which asks you';

/**
 * The stop of a masking whose records are counted and none written yet;
 * undefined when it goes on.
 *
 * @param asked - The org it masks, and the objects accepted by name.
 * @param plan - The automatic template's plan; none for written rules.
 * @param work - The objects of the run, each with its tally.
 * @param voice - What asked for it: a pipeline's step opens no question, and
 *   is told where one is.
 */
export async function maskingUnreadStop(
  deps: Pick<HandlerDeps, 'orgManager' | 'infraServices'>,
  asked: { orgId: string; acceptUnreadClassification?: readonly string[] },
  plan: MaskingNotSaid | undefined,
  work: ReadonlyArray<Parameters<typeof countedOf>[0]>,
  voice: DataOpsVoice | undefined,
): Promise<UnreadClassificationStop | undefined> {
  const { orgId, acceptUnreadClassification } = asked;
  const org = orgDisplayName(deps.orgManager.getOrg(orgId), orgId);
  const step = voice === 'step';
  return unreadClassificationStop(
    { act: 'masking', org, ...notSaidToMasking(plan, work.map(countedOf)) },
    acceptUnreadClassification,
    step ? undefined : deps.infraServices,
    step ? ({ unread }) => (unread.length > 0 ? FROM_THE_PAGE : IN_THE_STEP) : undefined,
  );
}
