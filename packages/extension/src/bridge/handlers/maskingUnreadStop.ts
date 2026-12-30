/**
 * What stops a masking of recognized personal fields before its first write,
 * while the org does not say how it classifies the fields of an object it
 * masks: asked in the window, refused where nobody is there to answer.
 */

import type { AutomaticMaskingPlan } from '@sandforge/shared';
import { orgDisplayName } from '@sandforge/shared';

import type { DataOpsVoice } from '../../modules/dataops/dataOpsAutomation.js';
import { unreadOfMasking } from '../../modules/dataops/maskingUnread.js';
import type { HandlerDeps } from './HandlerTypes.js';
import { countedOf } from './neverChangedCounts.js';
import {
  unreadClassificationStop,
  type UnreadClassificationStop,
} from './unreadClassificationStop.js';

/** Where a step's masking is accepted, whose settings accept no such object. */
const FROM_THE_PAGE = 'mask it from the DataOps page, which asks you';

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
  plan: Pick<AutomaticMaskingPlan, 'classificationRefused'> | undefined,
  work: ReadonlyArray<Parameters<typeof countedOf>[0]>,
  voice: DataOpsVoice | undefined,
): Promise<UnreadClassificationStop | undefined> {
  const { orgId, acceptUnreadClassification } = asked;
  const org = orgDisplayName(deps.orgManager.getOrg(orgId), orgId);
  const unread = unreadOfMasking(plan, work.map(countedOf));
  const step = voice === 'step';
  return unreadClassificationStop(
    { act: 'masking', org, unread },
    acceptUnreadClassification,
    step ? undefined : deps.infraServices,
    step ? () => FROM_THE_PAGE : undefined,
  );
}
