/**
 * What the org says of the emails and phone numbers a seed from the panel
 * writes, read for the confirmation before Start: the fields that hold one,
 * and the validation rules that may refuse the form it writes them in.
 *
 * A seed writes every address and number so that it reaches nobody, and a
 * rule of the org may want another form: `\.[A-Z]{2,4}$` refuses a domain
 * under `.example`. The run then sends the record again in another form, and
 * without the field at last. The panel names these rules on its confirmation,
 * the command on its `--dry-run`, for each entry as it is drawn, and under
 * `--json`: which rule is one is decided here, once, for all three.
 *
 * Read as an Autopilot plan reads its own (`readPlanValidationRules`): off
 * the formulas, never evaluated, less the rules that hold only on a change of
 * a record. One a custom permission the user holds lifts refuses nothing of
 * the run, and is left out.
 */
import type {
  AutopilotValidationRule,
  MutedAutomationAlsoLifted,
  SeedAutomationPreview,
  SeedContactPointFields,
  SeedContactPointRule,
  SeedContactPointRules,
} from '@sandforge/shared';
import { contactPointOf, namesAPhone } from '@sandforge/shared';
import {
  describeOver,
  planRulesReadsOver,
  readPlanValidationRules,
  type ObjectDescribe,
  type PlanRulesReads,
} from '../autopilot/autopilotValidationRules.js';
import { drawnFieldsOf, unreachableRuleLines } from '../forge/stages/contactPointForms.js';

/** What the read goes through: the org's connection. */
type ContactPointRulesConnection = Parameters<typeof planRulesReadsOver>[0];

/** Holds a read to its time: `TimeoutManager.withTimeout`, bound to the confirmation's. */
type WithinItsTime = <T>(what: string, read: () => Promise<T>) => Promise<T>;

/**
 * Both reads of a confirmation, each object described once for the two. Never
 * throws: a confirmation goes on without what the org would not say.
 */
export async function readSeedContactPoints(
  conn: ContactPointRulesConnection,
  objectApiNames: readonly string[],
  within: WithinItsTime,
): Promise<Required<Pick<SeedAutomationPreview, 'contactPointRules' | 'contactPointFields'>>> {
  const describe = describedOnce(conn);
  const [contactPointRules, contactPointFields] = await Promise.all([
    within('seed validation rules', () =>
      readSeedContactPointRules(conn, objectApiNames, describe),
    ).catch((err: unknown) => ({ rules: [], unread: reasonOf(err) })),
    within('seed contact point fields', () =>
      readSeedContactPointFields(objectApiNames, describe),
    ).catch(() => []),
  ]);
  return { contactPointRules, contactPointFields };
}

/** The describe of each object, asked of the org the first time alone. */
function describedOnce(conn: ContactPointRulesConnection): ObjectDescribe {
  const over = describeOver(conn);
  const asked = new Map<string, ReturnType<ObjectDescribe>>();
  return (objectApiName) => {
    const known = asked.get(objectApiName) ?? over(objectApiName);
    asked.set(objectApiName, known);
    return known;
  };
}

/**
 * The fields of each object that hold an email or a phone number, or are named
 * for one, with the types the org gives them: a phone field its name does not
 * tell (`Direct_Line__c`), and a count or a flag it does (`Mobile_Users__c`).
 * An object the org would not describe is left out: the panel then goes by the
 * names of its fields.
 */
export async function readSeedContactPointFields(
  objectApiNames: readonly string[],
  describe: ObjectDescribe,
): Promise<SeedContactPointFields[]> {
  const read = await Promise.all(
    objectApiNames.map(async (objectApiName): Promise<SeedContactPointFields[]> => {
      try {
        const { fields } = await describe(objectApiName);
        return [
          {
            objectApiName,
            fields: fields
              .filter(
                ({ name, type }) =>
                  contactPointOf(name, type) !== undefined ||
                  contactPointOf(name, 'string') !== undefined ||
                  namesAPhone(name),
              )
              .map(({ name, type }) => ({ name, type })),
          },
        ];
      } catch {
        return [];
      }
    }),
  );
  return read.flat();
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Whether a rule may refuse the form a seed writes an email or a phone number
 * in: its formula reads one, and nothing lifts it for the run, neither a
 * custom permission the user holds nor what the run's mute assigns.
 */
function mayRefuseAForm(
  rule: Pick<AutopilotValidationRule, 'readsUnreachable' | 'held' | 'liftedByMute'>,
): boolean {
  return (
    (rule.readsUnreachable ?? []).length > 0 &&
    (rule.held ?? []).length === 0 &&
    rule.liftedByMute === undefined
  );
}

/** A rule of a plan's list as a seed names it, with the fields it reads. */
function namedRule(rule: AutopilotValidationRule, reads: readonly string[]): SeedContactPointRule {
  const { objectApiName, name, message, field } = rule;
  return {
    objectApiName,
    name,
    message,
    ...(field !== undefined ? { field } : {}),
    reads: [...reads],
  };
}

/** The rules the entries of a dry run may meet, told as each entry is drawn. */
export interface SeedDryRunRules {
  /**
   * The lines of an entry: one per rule on an email or a phone number its
   * records hold that no entry before it was said for, and why the org would
   * not list its rules, once.
   */
  linesOf: (
    objectApiName: string,
    records: ReadonlyArray<Readonly<Record<string, unknown>>>,
  ) => Promise<string[]>;
  /** What was said of every entry so far, as the panel's confirmation is given it. */
  met: () => SeedContactPointRules;
}

/**
 * The rules a dry run names, off the records it draws. An object given twice
 * is asked about once, and each of its entries told by its own fields: the
 * second may draw a number where the first drew none.
 *
 * @param lifted - What the run's mute lifts beside what it silences
 *   (`MutePlan.alsoLifts`); absent for a run that does not mute.
 */
export function seedDryRunRules(
  conn: ContactPointRulesConnection,
  lifted?: readonly MutedAutomationAlsoLifted[],
): SeedDryRunRules {
  const over = planRulesReadsOver(conn);
  const listed = new Map<string, ReturnType<PlanRulesReads['rules']>>();
  const rulesOf = (objectApiName: string): ReturnType<PlanRulesReads['rules']> => {
    const key = objectApiName.toLowerCase();
    const known = listed.get(key) ?? over.rules([objectApiName]);
    listed.set(key, known);
    return known;
  };
  let held: ReturnType<PlanRulesReads['held']> | undefined;
  const met = new Map<string, SeedContactPointRule>();
  let unread: string | undefined;
  return {
    linesOf: async (objectApiName, records) => {
      const drawn = drawnFieldsOf(records);
      if (drawn.length === 0) return [];
      const list = await readPlanValidationRules(
        {
          rules: () => rulesOf(objectApiName),
          held: () => (held ??= over.held()),
          unreachable: async () => drawn,
        },
        [objectApiName],
        lifted,
      );
      if (list.unread !== undefined) {
        if (unread !== undefined) return [];
        unread = list.unread;
        return [
          `the validation rules of the target could not be listed (${unread}): one may refuse ` +
            'the emails and phone numbers the run writes unreachable',
        ];
      }
      return list.rules.filter(mayRefuseAForm).flatMap((rule) => {
        const key = `${rule.objectApiName}.${rule.name}`;
        const said = met.get(key)?.reads ?? [];
        const reads = rule.readsUnreachable ?? [];
        if (reads.every((field) => said.includes(field))) return [];
        met.set(key, namedRule(rule, [...new Set([...said, ...reads])]));
        return unreachableRuleLines([{ name: rule.name, reads }], drawn);
      });
    },
    met: () => ({ rules: [...met.values()], ...(unread !== undefined ? { unread } : {}) }),
  };
}

/**
 * The rules of `objectApiNames` whose formula reads an email or a phone field
 * of the object, or why the org would not list them. Never throws: a
 * confirmation goes on without them.
 */
export async function readSeedContactPointRules(
  conn: ContactPointRulesConnection,
  objectApiNames: readonly string[],
  describe: ObjectDescribe = describeOver(conn),
): Promise<SeedContactPointRules> {
  try {
    const reads = planRulesReadsOver(conn, describe);
    const list = await readPlanValidationRules(reads, objectApiNames);
    if (list.unread !== undefined) return { rules: [], unread: list.unread };
    const reading = list.rules.filter(mayRefuseAForm);
    const required = new Map<string, ReadonlySet<string>>();
    for (const { objectApiName } of reading) {
      if (!required.has(objectApiName)) {
        required.set(objectApiName, await requiredFieldsOf(describe, objectApiName));
      }
    }
    return {
      rules: reading.map((rule) => {
        const reads = rule.readsUnreachable ?? [];
        const asked = reads.filter((read) => required.get(rule.objectApiName)?.has(read));
        return {
          ...namedRule(rule, reads),
          ...(asked.length > 0 ? { required: asked } : {}),
        };
      }),
    };
  } catch (err: unknown) {
    return { rules: [], unread: reasonOf(err) };
  }
}

/**
 * The fields the org requires of a record it creates and gives no value of
 * its own: a seed fills them whether its template has a rule for them or not.
 * None when the describe cannot be read.
 */
async function requiredFieldsOf(
  describe: ObjectDescribe,
  objectApiName: string,
): Promise<ReadonlySet<string>> {
  const described = await describe(objectApiName).catch(() => undefined);
  return new Set(
    (described?.fields ?? [])
      .filter((field) => field.createable && !field.nillable && !field.defaultedOnCreate)
      .map((field) => field.name),
  );
}
