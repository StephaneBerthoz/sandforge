/**
 * The target's active duplicate rules on the objects an Autopilot plan
 * writes, named with the plan and again with the run's result.
 *
 * The run's inserts let a match be saved, so a rule that reports gathers the
 * records it finds alike in a duplicate record set. Its items go with their
 * records; the set stays, empty. Autopilot has no removal, and neither its
 * plan nor its result named a rule: whoever deleted what a run wrote found
 * those sets, and nothing said where they came from. A rewind to the
 * checkpoint taken first deletes them (`checkpoint/rewindDuplicateSets.ts`).
 *
 * Whether a rule alerts, reports or blocks is in its metadata alone, which is
 * not read: the plan names the rules, and says what each kind does.
 */

import type { AutopilotPlanDuplicateRules, ForgeTargetAutomation } from '@sandforge/shared';
import { DUPLICATE_RULES_SOQL } from '../forge/TargetAutomationReader.js';

/** What the rules are read through: one query of the target. */
export interface DuplicateRulesOrg {
  query: (soql: string) => PromiseLike<{ records: Array<Record<string, unknown>> }>;
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The list held to `objectApiNames`, in their order: a fit writes some of a plan's objects. */
export function duplicateRulesFor(
  list: AutopilotPlanDuplicateRules,
  objectApiNames: readonly string[],
): AutopilotPlanDuplicateRules {
  const rulesOf = new Map(list.objects.map((o) => [o.objectApiName.toLowerCase(), o.rules]));
  return {
    ...list,
    objects: objectApiNames.flatMap((objectApiName) => {
      const rules = rulesOf.get(objectApiName.toLowerCase()) ?? [];
      return rules.length > 0 ? [{ objectApiName, rules }] : [];
    }),
  };
}

/** The rules of `objectApiNames` out of a read of what the target runs, or why it holds none of them. */
export function duplicateRulesReadIn(
  read: ForgeTargetAutomation | { unread: string },
  objectApiNames: readonly string[],
): AutopilotPlanDuplicateRules {
  if (!('objects' in read)) return { objects: [], unread: read.unread };
  const refused = read.unread.find(({ part }) => part === 'duplicateRules');
  if (refused) return { objects: [], unread: refused.reason };
  return duplicateRulesFor(
    {
      objects: read.objects.map(({ objectApiName, duplicateRules = [] }) => ({
        objectApiName,
        rules: duplicateRules.map(({ name }) => name),
      })),
    },
    objectApiNames,
  );
}

/** The rules of `objectApiNames` asked of the target, one query; what it would not say is said. */
export async function readDuplicateRules(
  org: DuplicateRulesOrg,
  objectApiNames: readonly string[],
): Promise<AutopilotPlanDuplicateRules> {
  let rows: Array<Record<string, unknown>>;
  try {
    rows = (await org.query(DUPLICATE_RULES_SOQL)).records;
  } catch (err: unknown) {
    return { objects: [], unread: err instanceof Error ? err.message : String(err) };
  }
  const objects = new Map<string, string[]>();
  for (const row of rows) {
    const name = textOf(row.MasterLabel) || textOf(row.DeveloperName);
    const objectApiName = textOf(row.SobjectType);
    objects.set(objectApiName, [...(objects.get(objectApiName) ?? []), name]);
  }
  return duplicateRulesFor(
    {
      objects: [...objects].map(([objectApiName, rules]) => ({
        objectApiName,
        rules: rules.sort((a, b) => a.localeCompare(b)),
      })),
    },
    objectApiNames,
  );
}

/**
 * The rules on the objects a run wrote records of, for its result: nothing
 * when it wrote none, or no rule watches what it wrote.
 *
 * @param outcomes - Per object, what the run wrote of it.
 */
export function duplicateRulesOnWritten(
  list: AutopilotPlanDuplicateRules | undefined,
  outcomes: Readonly<Record<string, { written: number }>> = {},
): AutopilotPlanDuplicateRules | undefined {
  const written = Object.keys(outcomes).filter((name) => (outcomes[name]?.written ?? 0) > 0);
  if (!list || written.length === 0) return undefined;
  const on = duplicateRulesFor(list, written);
  return on.objects.length > 0 || on.unread !== undefined ? on : undefined;
}

/** What each kind of rule does, and what stays of what one reports. */
function effectLine(target: string): string {
  return (
    'a record a rule only alerts on is written, one a rule blocks is refused; what a rule reports, ' +
    `a duplicate record set, stays in ${target}, empty, once its records are deleted by hand: ` +
    'a rewind to a checkpoint taken first (--checkpoint-first) deletes it with them'
  );
}

/**
 * The command's lines on the rules, of a plan or of a run's result: nothing
 * where no rule watches its objects.
 *
 * @param target - The target, as the command names it.
 * @param of - `run` for the result, which says what the run wrote.
 */
export function duplicateRuleLines(
  list: AutopilotPlanDuplicateRules | undefined,
  target: string,
  of: 'plan' | 'run' = 'plan',
): string[] {
  if (!list) return [];
  if (list.unread !== undefined) {
    return [
      `duplicate rules: those of ${target} could not be read (${list.unread}): one that blocks may ` +
        'refuse a record, one that reports leaves duplicate record sets',
    ];
  }
  if (list.objects.length === 0) return [];
  return [
    `duplicate rules: those of ${target} active on what the ${of === 'plan' ? 'plan writes' : 'run wrote'}`,
    ...list.objects.map(({ objectApiName, rules }) => `  ${objectApiName}: ${rules.join(', ')}`),
    `  ${effectLine(target)}`,
  ];
}
