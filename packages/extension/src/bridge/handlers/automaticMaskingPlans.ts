import type { Connection } from 'jsforce';
import { TIED_PAST_BOUND, type AnonymizationTemplateRule } from '@sandforge/shared';

import type { PlannedAutomaticTemplate } from '../../modules/dataops/automaticTemplate.js';
import {
  frozenAutomaticTemplate,
  planAutomaticTemplate,
} from '../../modules/dataops/automaticTemplate.js';
import { tallyInForce } from '../../core/connection/requestTally.js';
import { toolingReadOf } from '../../core/precheck/readOrgClassification.js';
import type { ToolingRead } from '../../core/precheck/fieldDefinitions.js';
import { orgFigures } from '../../modules/dataops/orgFigures.js';
import type { OtherObjectsRead } from '../../modules/dataops/otherPersonalObjects.js';
import type { InventoryDetector } from '../../modules/dataops/PersonalDataInventory.js';
import { orgSession, type OrgSession } from '../../modules/dataops/RecordRemoval.js';
import type { RecognizedSince } from '../../modules/dataops/recognizedSince.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';

/**
 * How long a plan stands for the run it was shown before: past it, the org is
 * read again. A tab left open kept its plan for as long as the window lived,
 * and a run days later left in clear a field classified meanwhile.
 */
const PLAN_KEPT_MS = 60 * 60_000;

/** The code of a masking refused because its rules are no longer those shown before it. */
export const MASKING_RULES_CHANGED = 'MASKING_RULES_CHANGED';

/** What one plan reads an org through. */
export interface ReadsOfAPlan {
  session: Pick<OrgSession, 'describe' | 'query'> & Partial<Pick<OrgSession, 'describeGlobal'>>;
  tooling?: ToolingRead;
  /** How the objects no run masks unasked are looked for; not at all when absent. */
  others?: OtherObjectsRead;
}

/**
 * The reads of a plan over a connection. Of a command held to a number of
 * requests, those that look for the other objects of the org are not sent:
 * the masking takes them, and what was not looked for is said.
 */
export function readsOfPlan(conn: Connection): ReadsOfAPlan {
  return {
    session: orgSession(conn, 'dataops:anonymize'),
    tooling: toolingReadOf(conn),
    others:
      tallyInForce()?.left() === undefined
        ? { figures: () => orgFigures(conn) }
        : { unread: TIED_PAST_BOUND },
  };
}

/** What the plans read an org through. */
export interface AutomaticPlanReads {
  /** The org's session, its Tooling reads and its figures. */
  reads: (orgId: string) => Promise<ReadsOfAPlan>;
  /** The pre-flight detector. */
  detector: () => InventoryDetector;
  /** The objects the automatic template masks when a run names none (`defaultAutomaticObjects`). */
  shippedObjects: readonly string[];
  /** The rules kept of the org's run of the automatic template that stopped, given what is asked. */
  keptRules: (orgId: string, asked: ResumeAskedOf) => AnonymizationTemplateRule[] | undefined;
}

/** What tells the run a resume carries on: its id, when it is known, its objects and its filter. */
export interface ResumeAskedOf {
  resumeFrom?: string;
  objects?: readonly string[];
  where?: string;
}

/** How a plan is wanted: read from the org again, or the one already shown when there is one. */
export type AutomaticPlanRead = 'again' | 'kept';

/**
 * The plans of the automatic masking template, kept for an hour per org and
 * objects: what Preview showed is what the confirmation lists and Apply masks
 * with, though a sample read again could name one field more. Preview reads
 * the org again; the confirmation and Apply take the plan Preview or the
 * confirmation made, and read one when there is none. A run that ends
 * forgets it: the next one reads the org again. A run never masks with rules
 * other than those shown last: it is refused, and they are shown again.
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
  /** The rules last shown per org and objects: those whoever asks for the run has read. */
  private readonly shown = new Map<string, PlannedAutomaticTemplate['plan']['rules']>();

  /** @param reads - How the plans read the org. */
  constructor(private readonly reads: AutomaticPlanReads) {}

  /**
   * The rules a run of the automatic template masks an org with, to show
   * before it: those the org gives now, or, for a resume, those of the run
   * that stopped.
   *
   * @param orgId - The org it masks.
   * @param objects - The objects it names; none, the default ones.
   * @param read - Read the org again, or take the plan already made.
   * @param resume - Of a resume, what tells the run it carries on.
   */
  async of(
    orgId: string,
    objects: readonly string[] | undefined,
    read: AutomaticPlanRead,
    resume?: ResumeAskedOf,
  ): Promise<PlannedAutomaticTemplate> {
    const frozen = resume ? this.frozen(orgId, resume) : undefined;
    if (frozen) return frozen;
    const planned = await this.plan(orgId, objects, read);
    this.shown.set(this.key(orgId, objects), planned.plan.rules);
    return planned;
  }

  /**
   * {@link of}, for the run that masks. The rules it takes can be others than
   * those shown last — read again past the hour, or once another run of the
   * org ended —, and what it masks cannot be undone: it is then refused and
   * masks nothing. The rules just read are kept, for whoever asks to be shown.
   *
   * @param read - `again` for a run nobody is shown the rules of: never refused.
   * @returns The rules, or why the run is refused (`MASKING_RULES_CHANGED`).
   */
  async ofRun(
    orgId: string,
    objects: readonly string[] | undefined,
    read: AutomaticPlanRead,
    resume?: ResumeAskedOf,
  ): Promise<PlannedAutomaticTemplate | { changed: string }> {
    const frozen = resume ? this.frozen(orgId, resume) : undefined;
    if (frozen) return frozen;
    const planned = await this.plan(orgId, objects, read);
    const shown = this.shown.get(this.key(orgId, objects));
    if (!shown || read === 'again' || resume) return planned;
    const added = rulesOnlyIn(planned.plan.rules, shown);
    // A field masked another way is said once, by the rule it has now.
    const still = new Set(planned.plan.rules.map((rule) => rule.fieldPattern));
    const dropped = rulesOnlyIn(
      shown.filter((rule) => !still.has(rule.fieldPattern)),
      planned.plan.rules,
    );
    if (added.length === 0 && dropped.length === 0) return planned;
    const differs = [
      ...(added.length > 0 ? [`now masks ${added.join(', ')}`] : []),
      ...(dropped.length > 0 ? [`no longer masks ${dropped.join(', ')}`] : []),
    ].join(', and ');
    return {
      changed:
        'The rules the org gives this masking are not those shown before it: it ' +
        `${differs}. Nothing was masked. Ask for it again: the rules it masks with are listed first.`,
    };
  }

  /**
   * What a resume leaves as it is, that a run of the same objects would mask
   * today: the fields the org's plan names and the kept rules do not, and the
   * texts the kept rules read for the people they name (`redact`) that the
   * plan replaces whole, a job title the org classifies as personal since.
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
    const masked = new Map(
      kept.plan.rules.map((rule) => [rule.fieldPattern.toLowerCase(), rule.ruleType]),
    );
    const recognizedSince = today.plan.rules
      .filter((rule) => {
        const before = masked.get(rule.fieldPattern.toLowerCase());
        return before === undefined || (before === 'redact' && rule.ruleType !== 'redact');
      })
      .map((rule) => rule.fieldPattern);
    // Of the objects the resume masks alone: another the org would not read is a run's to say.
    // One it reads without its classification may hold a field classified since.
    const unread = [...today.plan.unread, ...today.plan.classificationRefused].filter((o) =>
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
    const { session, tooling, others } = await this.reads.reads(orgId);
    const planned = await planAutomaticTemplate(
      session,
      this.reads.detector(),
      { orgId, ...(objects ? { objects } : {}) },
      this.reads.shippedObjects,
      tooling,
      others,
    );
    const at = Date.now();
    planned.plan.readAt = new Date(at).toISOString();
    this.kept.set(key, { planned, at });
    return planned;
  }

  /**
   * The plan the org's stopped run of the automatic template masked with,
   * as its checkpoint keeps it; none when no such run is kept.
   *
   * @param asked - What tells that run from another that stopped.
   */
  frozen(orgId: string, asked: ResumeAskedOf): PlannedAutomaticTemplate | undefined {
    const rules = this.reads.keptRules(orgId, asked);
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

/** The rules of `rules` that `others` has not, a field masked another way among them, as a person reads them. */
function rulesOnlyIn(
  rules: ReadonlyArray<{ fieldPattern: string; ruleType: string }>,
  others: ReadonlyArray<{ fieldPattern: string; ruleType: string }>,
): string[] {
  const said = (rule: { fieldPattern: string; ruleType: string }): string =>
    `${rule.fieldPattern} (${rule.ruleType})`;
  const known = new Set(others.map(said));
  return rules.map(said).filter((rule) => !known.has(rule));
}
