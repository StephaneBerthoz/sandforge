/**
 * The fields each matching rule of a target compares, read from its
 * `MatchingRuleItem` rows once a run and org, for a duplicate rule's refusal
 * whose answer lists none (`fieldsMatchedOn`): field names alone, never a
 * value. Read only when such a refusal comes, never before.
 *
 * A custom matching rule has its items there; a standard one
 * (`Standard_*_Match_Rule`) has none. A read that fails says nothing either:
 * both leave the rule's fields unknown, which the writer answers prudently.
 */

/** Every matching rule's items, by the rule's DeveloperName. */
export const MATCHING_RULE_ITEMS_SOQL =
  'SELECT MatchingRule.DeveloperName, Field FROM MatchingRuleItem';

/** A query of an org, as the run's reads give one. */
export type QueryOrg = (orgId: string, soql: string) => Promise<Record<string, unknown>[]>;

/** A rule's DeveloperName, as a refusal names it: compared whatever its case. */
function keyOf(rule: string): string {
  return rule.toLowerCase();
}

/** The items of each rule, from the rows of {@link MATCHING_RULE_ITEMS_SOQL}. */
function itemsByRule(rows: readonly Record<string, unknown>[]): Map<string, string[]> {
  const byRule = new Map<string, string[]>();
  for (const row of rows) {
    const rule = (row['MatchingRule'] as { DeveloperName?: unknown } | null | undefined)
      ?.DeveloperName;
    const field = row['Field'];
    if (typeof rule !== 'string' || typeof field !== 'string' || field === '') continue;
    const items = byRule.get(keyOf(rule)) ?? [];
    if (!items.includes(field)) items.push(field);
    byRule.set(keyOf(rule), items);
  }
  return byRule;
}

/** The matching rules' items of the orgs a run writes to. */
export class MatchingRuleItems {
  private readonly reading = new Map<string, Promise<void>>();
  private readonly read = new Map<string, ReadonlyMap<string, string[]>>();

  /** @param query - The run's query; absent, no rule's items are ever known. */
  constructor(private readonly query: QueryOrg | undefined) {}

  /** Read the org's items, once: a second call waits for the first. */
  load(orgId: string): Promise<void> {
    const query = this.query;
    if (!query) return Promise.resolve();
    let reading = this.reading.get(orgId);
    if (!reading) {
      reading = query(orgId, MATCHING_RULE_ITEMS_SOQL).then(
        (rows) => void this.read.set(orgId, itemsByRule(rows)),
        () => void this.read.set(orgId, new Map()),
      );
      this.reading.set(orgId, reading);
    }
    return reading;
  }

  /** The fields a rule of the org compares, once read; undefined when not known. */
  itemsOf(orgId: string, rule: string): readonly string[] | undefined {
    return this.read.get(orgId)?.get(keyOf(rule));
  }
}
