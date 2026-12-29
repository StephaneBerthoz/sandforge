import type { AnonymizationTemplateRule } from '@sandforge/shared';

import type { PlannedAutomaticTemplate } from '../../modules/dataops/automaticTemplate.js';
import {
  frozenAutomaticTemplate,
  planAutomaticTemplate,
} from '../../modules/dataops/automaticTemplate.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import type { InventoryDetector } from '../../modules/dataops/PersonalDataInventory.js';
import type { OrgSession } from '../../modules/dataops/RecordRemoval.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';

/**
 * How long a plan stands for the run it was shown before: past it, the org is
 * read again. A tab left open kept its plan for as long as the window lived,
 * and a run days later left in clear a field classified meanwhile.
 */
const PLAN_KEPT_MS = 60 * 60_000;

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

/** What a resume leaves that a run would mask today, or why it could not be told. */
export interface RecognizedSince {
  /** The fields, each `Object.Field`; absent when there are none. */
  recognizedSince?: string[];
  recognizedSinceUnread?: string;
}

/**
 * The plans of the automatic masking template, kept for an hour per org and
 * objects: what Preview showed is what the confirmation lists and Apply masks
 * with, though a sample read again could name one field more. Preview reads
 * the org again; the confirmation and Apply take the plan Preview or the
 * confirmation made, and read one when there is none. A run that ends
 * forgets it: the next one reads the org again.
 *
 * A resume, and nothing else, masks with the rules the run it resumes started
 * with, which its checkpoint keeps: a new field found since would change the
 * rules, and the checkpoint would match nothing. Every run on the org took
 * them once: a field classified since the run that stopped kept its value
 * while the run said none was left, and a field gone from the org refused
 * each run with no way out.
 */
export class AutomaticMaskingPlans {
  private readonly kept = new Map<string, { planned: PlannedAutomaticTemplate; at: number }>();

  /** @param reads - How the plans read the org. */
  constructor(private readonly reads: AutomaticPlanReads) {}

  /**
   * The rules a run of the automatic template masks an org with: those the
   * org gives now, or, for a resume, those of the run that stopped.
   *
   * @param orgId - The org it masks.
   * @param objects - The objects it names; none, the default ones.
   * @param read - Read the org again, or take the plan already made.
   * @param resume - Whether it carries on the run that stopped.
   */
  async of(
    orgId: string,
    objects: readonly string[] | undefined,
    read: AutomaticPlanRead,
    resume = false,
  ): Promise<PlannedAutomaticTemplate> {
    return (resume ? this.frozen(orgId) : undefined) ?? this.plan(orgId, objects, read);
  }

  /**
   * What a resume leaves as it is, that a run of the same objects would mask
   * today: the fields the org's plan names and the kept rules do not.
   *
   * @param kept - The rules the resume masks with.
   */
  async since(
    orgId: string,
    objects: readonly string[] | undefined,
    kept: PlannedAutomaticTemplate,
  ): Promise<RecognizedSince> {
    let today: PlannedAutomaticTemplate;
    try {
      today = await this.plan(orgId, objects, 'kept');
    } catch (err: unknown) {
      return { recognizedSinceUnread: extractErrorMessage(err) };
    }
    const masked = new Set(kept.plan.rules.map((rule) => rule.fieldPattern.toLowerCase()));
    const recognizedSince = today.plan.rules
      .map((rule) => rule.fieldPattern)
      .filter((field) => !masked.has(field.toLowerCase()));
    // Of the objects the resume masks alone: another the org would not read is a run's to say.
    const unread = today.plan.unread.filter((o) =>
      kept.plan.objects.some((name) => name.toLowerCase() === o.objectApiName.toLowerCase()),
    );
    return {
      ...(recognizedSince.length > 0 ? { recognizedSince } : {}),
      ...(unread.length > 0
        ? { recognizedSinceUnread: unread.map((o) => `${o.objectApiName}: ${o.message}`).join(' ') }
        : {}),
    };
  }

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
    if (read === 'kept' && known && Date.now() - known.at < PLAN_KEPT_MS) return known.planned;
    const { session, tooling } = await this.reads.reads(orgId);
    const planned = await planAutomaticTemplate(
      session,
      this.reads.detector(),
      { orgId, ...(objects ? { objects } : {}) },
      this.reads.shippedObjects,
      tooling,
    );
    this.kept.set(key, { planned, at: Date.now() });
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
