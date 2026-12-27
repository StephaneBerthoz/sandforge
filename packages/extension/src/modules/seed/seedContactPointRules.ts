/**
 * The org's validation rules a seed from the panel may meet with the emails
 * and phone numbers it writes, read for the confirmation before Start.
 *
 * A seed writes every address and number so that it reaches nobody, and a
 * rule of the org may want another form: `\.[A-Z]{2,4}$` refuses a domain
 * under `.example`. The run then sends the record again in another form, and
 * without the field at last. The command's `--dry-run` named these rules;
 * the panel, which has no dry run, named none.
 *
 * Read as an Autopilot plan reads its own (`readPlanValidationRules`): off
 * the formulas, never evaluated, less the rules that hold only on a change of
 * a record. One a custom permission the user holds lifts refuses nothing of
 * the run, and is left out.
 */
import type { SeedContactPointRules } from '@sandforge/shared';
import {
  planRulesReadsOver,
  readPlanValidationRules,
} from '../autopilot/autopilotValidationRules.js';

/** What the read goes through: the org's connection. */
type ContactPointRulesConnection = Parameters<typeof planRulesReadsOver>[0];

/**
 * The rules of `objectApiNames` whose formula reads an email or a phone field
 * of the object, or why the org would not list them. Never throws: a
 * confirmation goes on without them.
 */
export async function readSeedContactPointRules(
  conn: ContactPointRulesConnection,
  objectApiNames: readonly string[],
): Promise<SeedContactPointRules> {
  try {
    const list = await readPlanValidationRules(planRulesReadsOver(conn), objectApiNames);
    if (list.unread !== undefined) return { rules: [], unread: list.unread };
    const reading = list.rules.filter(
      (rule) => (rule.readsUnreachable ?? []).length > 0 && (rule.held ?? []).length === 0,
    );
    const required = new Map<string, ReadonlySet<string>>();
    for (const { objectApiName } of reading) {
      if (!required.has(objectApiName)) {
        required.set(objectApiName, await requiredFieldsOf(conn, objectApiName));
      }
    }
    return {
      rules: reading.map(({ objectApiName, name, message, field, readsUnreachable = [] }) => {
        const asked = readsUnreachable.filter((read) => required.get(objectApiName)?.has(read));
        return {
          objectApiName,
          name,
          message,
          ...(field !== undefined ? { field } : {}),
          reads: [...readsUnreachable],
          ...(asked.length > 0 ? { required: asked } : {}),
        };
      }),
    };
  } catch (err: unknown) {
    return { rules: [], unread: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The fields the org requires of a record it creates and gives no value of
 * its own: a seed fills them whether its template has a rule for them or not.
 * None when the describe cannot be read.
 */
async function requiredFieldsOf(
  conn: ContactPointRulesConnection,
  objectApiName: string,
): Promise<ReadonlySet<string>> {
  const described = await conn
    .sobject(objectApiName)
    .describe()
    .catch(() => undefined);
  return new Set(
    (described?.fields ?? [])
      .filter((field) => field.createable && !field.nillable && !field.defaultedOnCreate)
      .map((field) => field.name),
  );
}
