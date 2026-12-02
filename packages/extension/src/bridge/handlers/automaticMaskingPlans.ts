import type { AnonymizationTemplateRule } from '@sandforge/shared';

import type { PlannedAutomaticTemplate } from '../../modules/dataops/automaticTemplate.js';
import {
  frozenAutomaticTemplate,
  planAutomaticTemplate,
} from '../../modules/dataops/automaticTemplate.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import type { InventoryDetector } from '../../modules/dataops/PersonalDataInventory.js';
import type { OrgSession } from '../../modules/dataops/RecordRemoval.js';

/** What the plans read an org through. */
export interface AutomaticPlanReads {
  /** The org's session and Tooling reads. */
  reads: (orgId: string) => Promise<{
    session: Pick<OrgSession, 'describe' | 'query'> & Partial<Pick<OrgSession, 'describeGlobal'>>;
    tooling?: ToolingRead;
  }>;
  /** The pre-flight detector. */
  detector: () => InventoryDetector;
  /** The objects the templates that ship mask: the automatic template's when a run names none. */
  shippedObjects: readonly string[];
  /** The rules the checkpoint of the org's stopped run of the automatic template keeps. */
  keptRules: (orgId: string) => AnonymizationTemplateRule[] | undefined;
}

/** How a plan is wanted: read from the org again, or the one already shown when there is one. */
export type AutomaticPlanRead = 'again' | 'kept';

/**
 * The plans of the automatic masking template, kept for the window per org
 * and objects: what Preview showed is what the confirmation lists and Apply
 * masks with, though a sample read again could name one field more. Preview
 * reads the org again; the confirmation and Apply take the plan Preview or
 * the confirmation made, and read one when there is none. A run that ends
 * forgets it: the next one reads the org again.
 *
 * A resume masks with the rules the run it resumes started with, which its
 * checkpoint keeps: a new field found since would change the rules, and the
 * checkpoint would match nothing.
 */
export class AutomaticMaskingPlans {
  private readonly kept = new Map<string, PlannedAutomaticTemplate>();

  /** @param reads - How the plans read the org. */
  constructor(private readonly reads: AutomaticPlanReads) {}

  /**
   * The plan of a run of the automatic template.
   *
   * @param orgId - The org it masks.
   * @param objects - The objects it names; none, the default ones.
   * @param read - Read the org again, or take the plan already made.
   */
  async plan(
    orgId: string,
    objects: readonly string[] | undefined,
    read: AutomaticPlanRead,
  ): Promise<PlannedAutomaticTemplate> {
    const key = this.key(orgId, objects);
    const known = this.kept.get(key);
    if (read === 'kept' && known) return known;
    const { session, tooling } = await this.reads.reads(orgId);
    const planned = await planAutomaticTemplate(
      session,
      this.reads.detector(),
      { orgId, ...(objects ? { objects } : {}) },
      this.reads.shippedObjects,
      tooling,
    );
    this.kept.set(key, planned);
    return planned;
  }

  /**
   * The plan the org's stopped run of the automatic template masked with,
   * as its checkpoint keeps it; none when no such run is kept.
   */
  frozen(orgId: string): PlannedAutomaticTemplate | undefined {
    const rules = this.reads.keptRules(orgId);
    return rules && rules.length > 0 ? frozenAutomaticTemplate(rules) : undefined;
  }

  /** Forget the org's plans: a run of them ended, and the next one reads the org again. */
  forget(orgId: string): void {
    for (const key of [...this.kept.keys()]) {
      if (key.startsWith(`${orgId}\u0000`)) this.kept.delete(key);
    }
  }

  private key(orgId: string, objects: readonly string[] | undefined): string {
    const named = objects && objects.length > 0 ? objects.map((o) => o.toLowerCase()) : ['*'];
    return `${orgId}\u0000${named.join(',')}`;
  }
}
