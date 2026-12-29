/**
 * The target's active validation rules on the objects an Autopilot plan
 * writes, as the plan names them beside what it counts: those that may refuse
 * its inserts, each with whether the user the run writes as holds a custom
 * permission that lifts it.
 *
 * Run for real, a plan of six records said nothing of the target's rules, and
 * the run wrote none: one rule refused its three accounts — it named a record
 * type, for a user holding one custom permission and not the one that lifts
 * it — and their three contacts followed them. Sync's simulation and Forge's
 * dry run had read the same rule for weeks.
 *
 * Read as they read it, and never evaluated: `toolingValidationRules` lists
 * the rules and marks those whose formula holds only on a change of a record,
 * and keeps what lifts each (`NOT($Permission.X)`, `bypassesOf`); what the
 * user holds is read as Forge's dry run reads it (`USER_PERMISSIONS_SOQL`),
 * one request, sent only when a formula names such a permission. The org
 * judges each record as it goes in; the plan only names.
 *
 * It loads Forge's gap reader: the panel's handler imports it as a plan is
 * made, never on the activation path.
 */

import type { Connection, DescribeSObjectResult } from 'jsforce';
import type {
  AutopilotPlanValidationRules,
  AutopilotRefusal,
  AutopilotValidationRule,
  ForgeContactPointKind,
  MutedAutomationAlsoLifted,
} from '@sandforge/shared';
import { VALIDATION_REFUSAL, ruleOfRefusal } from '@sandforge/shared';
import {
  toolingQueriesOver,
  toolingValidationRules,
  type ActiveValidationRule,
} from '../forge/TargetGapReader.js';
import {
  USER_PERMISSIONS_SOQL,
  permissionKey,
  toolingRetrievesOver,
} from '../forge/TargetAutomationReader.js';
import { queryAllPages } from '../forge/queryAllPages.js';
import { contactPointFieldsOf } from '../forge/stages/ContactPointNeutralizer.js';
import { contactPointRuleWords, contactPointsReadBy } from '../forge/stages/contactPointForms.js';

/** What a plan's rules are read through: the target's metadata, and what its user holds. */
export interface PlanRulesReads {
  /**
   * The active rules of the objects named, each with what lifts it:
   * `toolingValidationRules` asked for `liftedBy`.
   */
  rules: (objectApiNames: readonly string[]) => Promise<ActiveValidationRule[]>;
  /**
   * The custom permissions the user the run writes as holds, each by its key
   * as `permissionKey` makes it: its namespace and two underscores before its
   * name, in lower case.
   */
  held: () => Promise<ReadonlySet<string>>;
  /**
   * The email and phone fields of an object a run writes unreachable, by the
   * target's names (`contactPointFieldsOf` over its describe): what a rule
   * whose formula reads one is named beside. Absent, none is.
   */
  unreachable?: (
    objectApiName: string,
  ) => Promise<ReadonlyArray<{ name: string; kind: ForgeContactPointKind }>>;
}

/** How an object is described: over the connection, or once for several reads of it. */
export type ObjectDescribe = (objectApiName: string) => Promise<DescribeSObjectResult>;

/** Each object asked of the org, every time. */
export function describeOver(conn: Pick<Connection, 'sobject'>): ObjectDescribe {
  return (objectApiName) => conn.sobject(objectApiName).describe();
}

/** A value of a row as text, or nothing. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/**
 * {@link PlanRulesReads} over a connection to the target, for the command
 * line and the panel alike: the rules over its Tooling API, every page, as
 * Sync's simulation reads them, their formulas in Tooling composites; what
 * its user holds over its data API.
 *
 * @param describe - What describes an object a rule reads, when it was or will
 *   be described for something else too.
 */
export function planRulesReadsOver(
  conn: Pick<Connection, 'query' | 'queryMore' | 'tooling' | 'version' | 'request' | 'sobject'>,
  describe: ObjectDescribe = describeOver(conn),
): PlanRulesReads {
  const { tooling } = conn;
  return {
    rules: toolingValidationRules(
      async (soql) =>
        (
          await queryAllPages<Record<string, unknown>>(
            {
              query: async (q) => tooling.query<Record<string, unknown>>(q),
              queryMore: async (url) => tooling.queryMore<Record<string, unknown>>(url),
            },
            soql,
          )
        ).records,
      toolingQueriesOver(conn),
      toolingRetrievesOver(conn),
      { liftedBy: true, reads: true },
    ),
    held: async () =>
      new Set(
        (
          await queryAllPages<Record<string, unknown>>(
            {
              query: async (q) => conn.query<Record<string, unknown>>(q),
              queryMore: async (url) => conn.queryMore<Record<string, unknown>>(url),
            },
            USER_PERMISSIONS_SOQL,
          )
        ).records.map((row) =>
          permissionKey(textOf(row.NamespacePrefix), textOf(row.DeveloperName)),
        ),
      ),
    unreachable: async (objectApiName) =>
      contactPointFieldsOf(
        (await describe(objectApiName)).fields.map((field) => ({
          name: field.name,
          type: field.type,
          ...(typeof field.length === 'number' ? { length: field.length } : {}),
          queryable: true,
          createable: field.createable === true,
          isReference: field.type === 'reference',
        })),
      ).map(({ name, kind }) => ({ name, kind })),
  };
}

/** The keys of `liftedBy` the user holds. */
const heldOf = (liftedBy: readonly string[] | undefined, held: ReadonlySet<string>): string[] =>
  (liftedBy ?? []).filter((name) => held.has(name.toLowerCase()));

/**
 * The rules a simulation of a Sync and the preview of a Frozen load list, as
 * those that may refuse what the run writes: the target's active ones on the
 * objects named, less those a custom permission of the user it writes as
 * lifts, each with the fields its formula reads. What the user holds is asked
 * only when a formula names such a permission; not said, every rule is listed.
 *
 * @param lent - For a run that mutes the target's automation, the custom
 *   permissions the sets its mute would assign grant (`RunMute.lends`),
 *   which lift a rule for the run as those the user holds do. Asked only when
 *   a rule names a permission the user does not hold; not said, or a mute that
 *   would be refused, the rule is listed.
 */
export function rulesMetOver(
  conn: Parameters<typeof planRulesReadsOver>[0],
  lent?: () => Promise<ReadonlySet<string> | undefined>,
): (objectApiNames: readonly string[]) => Promise<Array<Omit<ActiveValidationRule, 'liftedBy'>>> {
  const reads = planRulesReadsOver(conn);
  const without = <T extends Pick<ActiveValidationRule, 'liftedBy'>>(
    rules: T[],
    held: ReadonlySet<string>,
  ): T[] => rules.filter(({ liftedBy }) => heldOf(liftedBy, held).length === 0);
  const liftable = (rules: ReadonlyArray<Pick<ActiveValidationRule, 'liftedBy'>>): boolean =>
    rules.some(({ liftedBy }) => (liftedBy ?? []).length > 0);
  const nothing = (): ReadonlySet<string> => new Set<string>();
  return async (objectApiNames) => {
    let rules = await reads.rules(objectApiNames);
    if (liftable(rules)) rules = without(rules, await reads.held().catch(nothing));
    if (lent && liftable(rules)) {
      rules = without(rules, (await lent().catch(nothing)) ?? nothing());
    }
    return rules.map(({ liftedBy: _liftedBy, ...rule }) => rule);
  };
}

/** What went wrong, in the words of the error. */
function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Read the rules of `objectApiNames` and what the user holds, and make the
 * plan's list of them ({@link planValidationRulesOf}). What the target would
 * not list, or would not say of its user, is said, and never stops a plan.
 *
 * @param lifted - What the run's mute lifts beside what it silences
 *   (`MutePlan.alsoLifts`); absent for a run that does not mute.
 */
export async function readPlanValidationRules(
  reads: PlanRulesReads,
  objectApiNames: readonly string[],
  lifted?: readonly MutedAutomationAlsoLifted[],
): Promise<AutopilotPlanValidationRules> {
  if (objectApiNames.length === 0) return { rules: [] };
  let read: ActiveValidationRule[];
  try {
    read = await reads.rules(objectApiNames);
  } catch (err: unknown) {
    return { rules: [], unread: reasonOf(err) };
  }
  // One request, sent only when a rule that may refuse an insert names a
  // permission that lifts it, as Forge's dry run sends it.
  const named = read.some((rule) => !rule.onChangeOnly && (rule.liftedBy ?? []).length > 0);
  let held: ReadonlySet<string> | { unread: string } | undefined;
  if (named) {
    try {
      held = await reads.held();
    } catch (err: unknown) {
      held = { unread: reasonOf(err) };
    }
  }
  // The email and phone fields of each object a rule's formula reads, which a
  // run writes unreachable: described only for an object such a rule is on.
  // Run into a client sandbox, a rule of `\.[A-Z]{2,4}$` refused `.invalid`.
  const unreachable = new Map<
    string,
    ReadonlyArray<{ name: string; kind: ForgeContactPointKind }>
  >();
  const reading = reads.unreachable;
  if (reading) {
    const objects = new Set(
      read
        .filter((rule) => !rule.onChangeOnly && (rule.reads ?? []).length > 0)
        .map((r) => r.objectApiName),
    );
    for (const objectApiName of objects) {
      unreachable.set(objectApiName, await reading(objectApiName).catch(() => []));
    }
  }
  return planValidationRulesOf(read, held, lifted, unreachable);
}

/** The permission a mute's plan lifts a rule with, and the set it assigns that grants it, if any. */
function liftOf(
  rule: Pick<AutopilotValidationRule, 'objectApiName' | 'name'>,
  lifted: readonly MutedAutomationAlsoLifted[] | undefined,
): { permission: string; permissionSet: string } | undefined {
  const lift = lifted?.find(
    (entry) =>
      entry.kind === 'validationRule' &&
      entry.name === rule.name &&
      entry.objectApiName.toLowerCase() === rule.objectApiName.toLowerCase(),
  );
  return lift && { permission: lift.permission, permissionSet: lift.permissionSet };
}

/**
 * The plan's list of the rules read: those that may refuse an insert, in the
 * order read — the plan's objects, then by name —, each with the permissions
 * that lift it, those of them the user holds, and the set the mute assigns
 * that lifts it for the run; and per object the names of those left out, whose
 * formula holds only on a change of a record.
 *
 * @param held - The keys of the custom permissions the user the run writes as
 *   holds; why they could not be read; or absent, not read for no rule names one.
 * @param lifted - What the run's mute lifts beside what it silences.
 * @param unreachable - Per object, the email and phone fields a run writes
 *   unreachable: a rule whose formula reads one names it (`readsUnreachable`).
 */
export function planValidationRulesOf(
  read: readonly ActiveValidationRule[],
  held?: ReadonlySet<string> | { unread: string },
  lifted?: readonly MutedAutomationAlsoLifted[],
  unreachable?: ReadonlyMap<string, ReadonlyArray<{ name: string; kind: ForgeContactPointKind }>>,
): AutopilotPlanValidationRules {
  const holds = held !== undefined && !('unread' in held) ? held : undefined;
  const rules: AutopilotValidationRule[] = [];
  const onChange = new Map<string, string[]>();
  for (const rule of read) {
    if (rule.onChangeOnly) {
      onChange.set(rule.objectApiName, [...(onChange.get(rule.objectApiName) ?? []), rule.name]);
      continue;
    }
    const liftedBy = rule.liftedBy;
    const heldOfIt = holds ? heldOf(liftedBy, holds) : [];
    const byMute =
      heldOfIt.length === 0 && (liftedBy ?? []).length > 0 ? liftOf(rule, lifted) : undefined;
    const readsUnreachable = contactPointsReadBy(
      rule.reads,
      unreachable?.get(rule.objectApiName) ?? [],
    ).map(({ field }) => field);
    rules.push({
      objectApiName: rule.objectApiName,
      name: rule.name,
      message: rule.message,
      ...(readsUnreachable.length > 0 ? { readsUnreachable } : {}),
      ...(rule.field !== undefined ? { field: rule.field } : {}),
      ...(liftedBy !== undefined ? { liftedBy: [...liftedBy] } : {}),
      ...(heldOfIt.length > 0 ? { held: heldOfIt } : {}),
      ...(byMute ? { liftedByMute: byMute } : {}),
    });
  }
  return {
    rules,
    ...(onChange.size > 0
      ? { onChangeOnly: [...onChange].map(([objectApiName, names]) => ({ objectApiName, names })) }
      : {}),
    ...(held !== undefined && 'unread' in held ? { heldUnread: held.unread } : {}),
  };
}

/**
 * The list with, on each rule whose bypass the user does not hold, what a mute
 * of the run would lift it with (`liftedIfMuted`): the panel lists a plan's
 * rules before the person ticks the mute, and named one the mute then lifted
 * as one its run would meet.
 *
 * @param lifts - What a mute of the run would lift beside what it silences
 *   (`MutePlan.alsoLifts`), or nothing where it would be refused: read only
 *   when there is such a rule, and what fails leaves the list as it is.
 */
export async function withLiftsIfMuted(
  list: AutopilotPlanValidationRules,
  lifts: () => Promise<readonly MutedAutomationAlsoLifted[] | undefined>,
): Promise<AutopilotPlanValidationRules> {
  const mayBeLifted = (rule: AutopilotValidationRule): boolean =>
    (rule.liftedBy ?? []).length > 0 && (rule.held ?? []).length === 0;
  if (!list.rules.some(mayBeLifted)) return list;
  const lifted = await lifts().catch(() => undefined);
  return {
    ...list,
    rules: list.rules.map((rule) => {
      const lift = mayBeLifted(rule) ? liftOf(rule, lifted) : undefined;
      return lift ? { ...rule, liftedIfMuted: lift } : rule;
    }),
  };
}

/**
 * The list narrowed to the rules of `objectApiNames`: a plan fitted to the
 * target's storage writes some of the objects of the plan it was fitted from,
 * whose rules were read once.
 */
export function planValidationRulesFor(
  list: AutopilotPlanValidationRules,
  objectApiNames: readonly string[],
): AutopilotPlanValidationRules {
  const writes = new Set(objectApiNames.map((name) => name.toLowerCase()));
  const kept = (objectApiName: string): boolean => writes.has(objectApiName.toLowerCase());
  const { onChangeOnly, ...rest } = list;
  const onChange = (onChangeOnly ?? []).filter((entry) => kept(entry.objectApiName));
  return {
    ...rest,
    rules: list.rules.filter((rule) => kept(rule.objectApiName)),
    ...(onChange.length > 0 ? { onChangeOnly: onChange } : {}),
  };
}

/** Custom permissions as a formula names them. */
function permissionsWords(names: readonly string[]): string {
  return names.map((name) => `$Permission.${name}`).join(' or ');
}

/**
 * What lifts a rule for the run, as the command's lines say it: held by the
 * user the run writes as, assigned by its mute, held by neither, not known.
 *
 * @param heldUnread - Whether what the user holds could not be read.
 */
export function liftWords(rule: AutopilotValidationRule, heldUnread = false): string {
  if ((rule.held ?? []).length > 0) {
    return `kept quiet for this run: the user it writes as holds ${permissionsWords(rule.held ?? [])}`;
  }
  if (rule.liftedByMute) {
    return (
      `lifted for the run: the mute assigns ${rule.liftedByMute.permissionSet}, which holds ` +
      permissionsWords([rule.liftedByMute.permission])
    );
  }
  if (rule.liftedBy === undefined) return 'its formula was not read: what lifts it is not known';
  if (rule.liftedBy.length === 0) return 'no custom permission lifts it';
  return heldUnread
    ? `lifted for a user who holds ${permissionsWords(rule.liftedBy)}; whether the user the run writes as does could not be read`
    : `lifted for a user who holds ${permissionsWords(rule.liftedBy)}, which the user the run writes as does not`;
}

/**
 * What the command's lines say of a plan's rules, after its write gate: per
 * object, each rule that may refuse its inserts, with the field it shows its
 * error on and its words, and under it what lifts it; then those left out,
 * whose formula holds only on a change; and what could not be read.
 *
 * @param target - The target, as the command names it.
 */
export function planValidationRuleLines(
  list: AutopilotPlanValidationRules,
  target: string,
  keepContactPoints = false,
): string[] {
  if (list.unread !== undefined) {
    return [
      `validation rules: those of ${target} could not be listed (${list.unread}): any of them ` +
        'may refuse a record',
    ];
  }
  const onChange = list.onChangeOnly ?? [];
  if (list.rules.length === 0 && onChange.length === 0) {
    return [`validation rules: ${target} has no active rule on the objects the plan writes`];
  }
  const lines = [
    `validation rules: those of ${target} that may refuse these inserts, read from its ` +
      'metadata; the plan does not evaluate them, the org does as each record goes in',
  ];
  const objects = [...new Set(list.rules.map((rule) => rule.objectApiName))];
  for (const objectApiName of objects) {
    lines.push(`  ${objectApiName}`);
    for (const rule of list.rules.filter((r) => r.objectApiName === objectApiName)) {
      const on = rule.field !== undefined ? ` on ${rule.field}` : '';
      lines.push(`    ${rule.name}${on}: ${rule.message ? `"${rule.message}"` : '(no message)'}`);
      lines.push(`      ${liftWords(rule, list.heldUnread !== undefined)}`);
      // A rule that may refuse the form the run writes an email or a phone
      // in, and what the run does then; nothing for a run that keeps them.
      if (!keepContactPoints && (rule.readsUnreachable ?? []).length > 0) {
        lines.push(
          `      ${contactPointRuleWords((rule.readsUnreachable ?? []).map((field) => ({ field })))}`,
        );
      }
    }
  }
  if (list.rules.length === 0) lines.push('  none may refuse an insert');
  if (onChange.length > 0) {
    lines.push(
      '  left out of them, their formula holding only on a change of a record, which an ' +
        'insert never is; the second pass, which fills lookups and gives statuses back, may ' +
        `meet them: ${onChange.map(({ objectApiName, names }) => `${objectApiName}: ${names.join(', ')}`).join('; ')}`,
    );
  }
  if (list.heldUnread !== undefined) {
    lines.push(
      `  the custom permissions of the user the run writes as could not be read: ${list.heldUnread}`,
    );
  }
  return lines;
}

/**
 * What the command's lines say under a refusal by a validation rule: the rule
 * of the plan's list that refused, by its words, and what lifts it; or that
 * the plan listed the rules that may. Nothing for another refusal, or a plan
 * whose rules were not read.
 */
export function refusedByRuleLine(
  list: AutopilotPlanValidationRules | undefined,
  objectApiName: string,
  refusal: Pick<AutopilotRefusal, 'statusCode' | 'message'>,
): string | undefined {
  if (!list || refusal.statusCode !== VALIDATION_REFUSAL) return undefined;
  if (list.unread !== undefined) {
    return 'refused by a validation rule of the target, which the plan could not list';
  }
  const rule = ruleOfRefusal(list, objectApiName, refusal);
  return rule
    ? `refused by ${rule.name}, among the validation rules the plan listed above: ` +
        liftWords(rule, list.heldUnread !== undefined)
    : 'refused by a validation rule of the target: the plan listed above those that may refuse ' +
        'these inserts';
}
