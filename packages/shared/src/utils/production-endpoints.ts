import type { ProductionEndpoints } from '../types/env.types.js';
import type { ForgeTargetAutomation } from '../types/forge.types.js';

/**
 * Whether what a run writes fires anything that may call out of the org — a
 * flow, an Apex trigger, a process, a workflow rule, or a trigger or flow on
 * the change events it publishes — or a part of the read that may hide one
 * was refused: when neither, the integrations are neither read nor said.
 */
export function automationMayCallOut(
  automation: Pick<ForgeTargetAutomation, 'objects' | 'unread' | 'changeEvents'>,
): boolean {
  return (
    automation.unread.length > 0 ||
    (automation.changeEvents?.subscribers.length ?? 0) > 0 ||
    automation.objects.some(
      (object) =>
        object.flows.length > 0 ||
        object.triggers.length > 0 ||
        (object.processes?.length ?? 0) > 0 ||
        (object.workflowRules?.length ?? 0) > 0,
    )
  );
}

/**
 * What a run's question says of the target's integrations that still name
 * production, from the read of its automation: what was found, or why it was
 * not read; nothing when nothing names production, and nothing when nothing
 * runs as the run writes — no flow, trigger, process or rule fires to call
 * them, and a line about them would only be noise. A read with a part
 * refused may hide what runs: then they are said.
 */
export function productionEndpointsToSay(
  automation: Pick<ForgeTargetAutomation, 'objects' | 'unread' | 'changeEvents' | 'endpoints'>,
): ProductionEndpoints | undefined {
  const endpoints = automation.endpoints;
  if (endpoints === undefined) return undefined;
  if (endpoints.found.length === 0 && endpoints.unread === undefined) return undefined;
  return automationMayCallOut(automation) ? endpoints : undefined;
}
