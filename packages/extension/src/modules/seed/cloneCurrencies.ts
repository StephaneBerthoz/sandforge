/**
 * The currencies a clone from an org writes its records in.
 *
 * The clone copied a record's currency as read. Run between two scratch orgs
 * whose target did not hold GBP active, two accounts and four contacts were
 * refused, "Account Currency: invalid currency code: GBP", where a Sync of the
 * same two orgs writes them. So the clone goes by the rule of every copy
 * (`core/common/recordCurrencies.ts`): a row in a currency the target does not
 * hold active goes in its corporate currency, each of its amounts converted at
 * the source's rates, and a row whose currency is its parent's has its amounts
 * converted as the parent's were. Its preview, which holds counts and no
 * record, counts the rows in each such currency and says the same of them.
 */

import type { CurrencyReplaced } from '@sandforge/shared';
import { exclusiveFieldsToDrop } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import {
  CURRENCY_FIELD,
  CURRENCY_FOLLOWS,
  CurrencyReplacementTally,
  DATED_RATE_FIELDS,
  currencyFieldsOf,
  datedRateOf,
  followParentCurrency,
  parentCurrencyChange,
  readRunCurrencies,
  replaceRowCurrency,
  type CurrencyChange,
  type RunCurrencies,
} from '../../core/common/recordCurrencies.js';

type Row = Record<string, unknown>;

/** An object's describe, as much as this module reads of it. */
export interface CurrencyDescribed {
  readonly fields: ReadonlyArray<{
    readonly name: string;
    readonly type?: string;
    readonly createable?: boolean;
    readonly scale?: number;
    readonly referenceTo?: readonly string[] | null;
  }>;
}

/** What an org is asked of its currencies through. */
export interface CloneCurrencyReads {
  readonly query: SoqlQuery;
  /** Its Tooling API, which reads its currency settings (`readOrgCurrencies`). */
  readonly settings?: SoqlQuery;
}

/** A connection, as much as {@link currencyReadsOf} takes of it. */
interface Queried {
  query(soql: string): PromiseLike<{ records: unknown[] }>;
}

/** An org's reads of its currencies, through its connection. */
export function currencyReadsOf(conn: Queried & { tooling?: Queried }): CloneCurrencyReads {
  const rowsOf =
    (api: Queried): SoqlQuery =>
    async (soql) =>
      (await api.query(soql)).records as Row[];
  return { query: rowsOf(conn), ...(conn.tooling ? { settings: rowsOf(conn.tooling) } : {}) };
}

/** Whether an org's describe of an object gives its records a currency: one of several currencies. */
export function holdsACurrency(described: CurrencyDescribed | undefined): boolean {
  return (described?.fields ?? []).some((field) => field.name === CURRENCY_FIELD);
}

/**
 * The currency of an object's rows, when the source holds one that no record
 * is created with: a product of an opportunity's, whose amounts go with its
 * parent's. The reader does not ask for it with the rest; it is read for the
 * clone alone, never written.
 */
export function currencyReadFor(source: CurrencyDescribed): string[] {
  const field = source.fields.find(({ name }) => name === CURRENCY_FIELD);
  return field?.createable === false ? [CURRENCY_FIELD] : [];
}

/** An object a preview counts, in the order the clone writes them. */
export interface CloneCurrencyObject {
  readonly objectApiName: string;
  readonly source: CurrencyDescribed | undefined;
  readonly target: CurrencyDescribed | undefined;
  /** Counts the rows the clone would send, per currency; asked only when it matters. */
  readonly count: () => Promise<ReadonlyMap<string, number>>;
}

/** What a preview says of an object's rows in a currency the target does not hold active. */
export interface CloneCurrenciesPreviewed {
  /**
   * Those rows, as the run will write them: `fields`, the currency fields
   * the clone writes of the object, whichever of its rows hold a value there.
   */
  replaced?: CurrencyReplaced[];
  /** Why they could not be counted, in the org's words. */
  unread?: string;
}

/** The currencies of one clone, or of its preview: see the module's comment. */
export class CloneCurrencies {
  private read?: Promise<RunCurrencies | undefined>;
  /** The change each row sent in another currency went through, by its source id. */
  private readonly changes = new Map<string, CurrencyChange>();
  private readonly said = new Map<string, CurrencyReplacementTally>();

  constructor(
    private readonly source: CloneCurrencyReads,
    private readonly target: CloneCurrencyReads,
  ) {}

  /** Both orgs' currencies, asked once; nothing when either holds one currency. */
  both(): Promise<RunCurrencies | undefined> {
    this.read ??= readRunCurrencies(this.source.query, this.target.query, {
      ...(this.source.settings ? { source: this.source.settings } : {}),
      ...(this.target.settings ? { target: this.target.settings } : {}),
    });
    return this.read;
  }

  /**
   * Put each row about to be written in a currency the target holds active,
   * its amounts converted into it. Neither org is asked for rows that carry
   * no currency, nor of a target that has one currency.
   *
   * @param described - The object as the target describes it.
   * @param payloads - The rows about to be written, changed in place.
   * @param sources - The same rows as read, side by side.
   * @param counted - Whether the object's result says them ({@link replacedOf}):
   *   not the rows linked to a record the platform wrote, which are not sent.
   */
  async convert(
    objectApiName: string,
    described: CurrencyDescribed | undefined,
    payloads: readonly Row[],
    sources: ReadonlyArray<Readonly<Row>>,
    counted = true,
  ): Promise<void> {
    const field = described?.fields.find(({ name }) => name === CURRENCY_FIELD);
    if (!described || !field) return;
    const own = field.createable !== false;
    if (!own && this.changes.size === 0) return;
    if (!sources.some((row) => typeof row[CURRENCY_FIELD] === 'string')) return;
    const currencies = await this.both();
    if (!currencies) return;
    const currencyFields = currencyFieldsOf(described.fields);
    const lookups = described.fields
      .filter(({ type }) => type === 'reference')
      .map(({ name }) => name);
    const tally = this.said.get(objectApiName) ?? new CurrencyReplacementTally();
    this.said.set(objectApiName, tally);
    payloads.forEach((payload, i) => {
      const source = sources[i] ?? {};
      const read = source[CURRENCY_FIELD];
      const change = own
        ? replaceRowCurrency(
            payload,
            { read, currencyFields, ratesOn: datedRateOf(objectApiName, source) },
            currencies,
          )
        : followParentCurrency(
            payload,
            {
              read,
              parent: parentCurrencyChange(objectApiName, source, lookups, (id) =>
                this.changes.get(id),
              ),
              currencyFields,
            },
            currencies,
          );
      if (counted) tally.add(objectApiName, change);
      const id = source['Id'];
      if (change && typeof id === 'string') this.changes.set(id, change);
    });
  }

  /** The rows of an object {@link convert} put in another currency, as its result says them. */
  replacedOf(objectApiName: string): CurrencyReplaced[] {
    return this.said.get(objectApiName)?.list() ?? [];
  }

  /**
   * What the run will write in another currency of each object, from the
   * count of its rows per currency. Nothing is counted between two orgs
   * whose target holds every currency of the source active.
   *
   * @param objects - The objects the clone writes rows of, in its order.
   */
  async previewed(
    objects: readonly CloneCurrencyObject[],
  ): Promise<Map<string, CloneCurrenciesPreviewed>> {
    const found = new Map<string, CloneCurrenciesPreviewed>();
    const carrying = objects.filter(
      ({ source, target }) => holdsACurrency(source) && holdsACurrency(target),
    );
    const currencies = carrying.length > 0 ? await this.both() : undefined;
    if (!currencies) return found;
    const lacks = (code: string): boolean => !currencies.target.active.has(code);
    if (![...currencies.source.active, ...currencies.source.rates.keys()].some(lacks)) return found;
    const counts = await Promise.all(
      carrying.map(({ count }) => count().catch((err: unknown) => extractErrorMessage(err))),
    );
    /** Per object, how a row of it read in each currency goes. */
    const changes = new Map<string, Map<string, CurrencyChange>>();
    carrying.forEach((object, at) => {
      const counted = counts[at];
      const { objectApiName } = object;
      if (typeof counted === 'string') {
        found.set(objectApiName, { unread: counted });
        return;
      }
      const replaced: CurrencyReplaced[] = [];
      const ofObject = new Map<string, CurrencyChange>();
      changes.set(objectApiName, ofObject);
      for (const [code, rows] of counted) {
        const change = lacks(code) ? changeOfARow(object, code, currencies, changes) : undefined;
        if (!change) continue;
        ofObject.set(code, change);
        const tally = new CurrencyReplacementTally();
        tally.add(objectApiName, change);
        replaced.push(...tally.list().map((entry) => ({ ...entry, rows })));
      }
      if (replaced.length > 0) found.set(objectApiName, { replaced });
    });
    return found;
  }
}

/**
 * How a row of an object read in `code` goes, tried on a row that holds a
 * value in every currency field the clone writes: what the run does of the
 * object's rows, short of which of them hold which amount.
 *
 * @param changes - How the rows of the objects written before go, per object and currency.
 */
function changeOfARow(
  { objectApiName, source, target }: CloneCurrencyObject,
  code: string,
  currencies: RunCurrencies,
  changes: ReadonlyMap<string, ReadonlyMap<string, CurrencyChange>>,
): CurrencyChange | undefined {
  const read = new Set((source?.fields ?? []).map(({ name }) => name));
  const written = (target?.fields ?? []).filter(
    ({ name, createable }) => createable !== false && read.has(name),
  );
  const row: Row = Object.fromEntries(
    written.filter(({ type }) => type === 'currency').map(({ name }) => [name, 1]),
  );
  for (const field of exclusiveFieldsToDrop(objectApiName, row)) delete row[field];
  const currencyFields = currencyFieldsOf(written);
  if (written.some(({ name }) => name === CURRENCY_FIELD)) {
    row[CURRENCY_FIELD] = code;
    const dated = DATED_RATE_FIELDS[objectApiName];
    const today = new Date().toISOString().slice(0, 10);
    return replaceRowCurrency(
      row,
      {
        read: code,
        currencyFields,
        ...(dated !== undefined ? { ratesOn: datedRateOf(objectApiName, { [dated]: today }) } : {}),
      },
      currencies,
    );
  }
  const follows = CURRENCY_FOLLOWS[objectApiName];
  const parents = (target?.fields ?? [])
    .filter(({ name, type }) => (follows !== undefined ? name === follows : type === 'reference'))
    .flatMap(({ referenceTo }) => referenceTo ?? []);
  const parent = parents.map((name) => changes.get(name)?.get(code)).find((change) => change);
  return followParentCurrency(row, { read: code, parent, currencyFields }, currencies);
}
