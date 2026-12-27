/**
 * Which of the objects a clone is about to write makes it read both orgs'
 * currencies, for its gate to count those reads of the target.
 *
 * A clone reads them the first time rows it writes carry a currency the
 * target takes, past the gate that prices its requests: a clone of
 * opportunities between two orgs of several currencies took of the target
 * three to five requests more than it had said.
 */

import { CURRENCY_FIELD, followsItsParentsCurrency } from '../../core/common/recordCurrencies.js';

/** What an object at the gate says of its rows: those in hand, or their count. */
interface ObjectAtTheGate {
  objectApiName: string;
  rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
  counted?: { rows: number };
}

/** What the run knows as its gate is asked. */
export interface CurrenciesOfARun {
  sourceOrgId: string;
  targetOrgId: string;
  config: {
    fieldExclusions: Readonly<Record<string, readonly string[]>>;
    fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
  };
  /** Both orgs' currencies once the run has asked for them; undefined until then. */
  currencies?: unknown;
}

/** The describe the run holds of an object of an org. */
type DescribeFields = (
  orgId: string,
  objectApiName: string,
) => Promise<ReadonlyArray<{ name: string; createable: boolean }>>;

/**
 * `objects`, the first whose rows make the run read both orgs' currencies
 * marked (`currencies`): its rows carry a currency, the run writes it under
 * its own name, the platform does not give it from a parent, and the target
 * takes it. None is marked once the run has read them, which what it sent
 * before its gate counts already, nor where either org holds one currency.
 *
 * Of an object counted rather than read, whether the source has the field
 * says whether its rows carry one. An object whose describe cannot be read is
 * not marked: its write says so itself.
 */
export async function withCurrenciesRead<O extends ObjectAtTheGate>(
  objects: readonly O[],
  run: CurrenciesOfARun,
  describe: DescribeFields,
): Promise<ReadonlyArray<O & { currencies?: true }>> {
  if (run.currencies !== undefined) return objects;
  const fieldOf = async (
    orgId: string,
    objectApiName: string,
  ): Promise<{ createable: boolean } | undefined> =>
    (await describe(orgId, objectApiName).catch(() => [])).find((f) => f.name === CURRENCY_FIELD);
  for (const [at, object] of objects.entries()) {
    const { objectApiName, rows, counted } = object;
    if (followsItsParentsCurrency(objectApiName)) continue;
    if (run.config.fieldExclusions[objectApiName]?.includes(CURRENCY_FIELD)) continue;
    if (run.config.fieldMappings[objectApiName]?.[CURRENCY_FIELD] !== undefined) continue;
    const carried = counted
      ? counted.rows > 0 && (await fieldOf(run.sourceOrgId, objectApiName)) !== undefined
      : rows.some((row) => typeof row[CURRENCY_FIELD] === 'string' && row[CURRENCY_FIELD] !== '');
    if (!carried || !(await fieldOf(run.targetOrgId, objectApiName))?.createable) continue;
    return objects.map((o, i) => (i === at ? { ...o, currencies: true as const } : o));
  }
  return objects;
}
