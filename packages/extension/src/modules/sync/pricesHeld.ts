/**
 * The prices of a Sync run the target holds already, told before a record is
 * written.
 *
 * A price book prices a product once: a price the target holds is refused,
 * and the run links the one it read to it (`recordsBehindRefusals`). Its
 * simulation and its gate counted it among the records to create: on a real
 * org a dry run said 2 prices to insert of a run that wrote none. So the
 * target is asked beforehand what the run asks it once refused
 * (`recordsHeldByKey`), for the rows a simulation prepared and for those a
 * gate reads of the source. A price that names no currency, in a target of
 * several, stays among those to create (`tellsItsCurrency`).
 */

import {
  PRICEBOOK_ENTRY_BOOK_FIELD as BOOK,
  PRICEBOOK_ENTRY_CURRENCY_FIELD as CURRENCY,
  PRICEBOOK_ENTRY_OBJECT,
  PRICEBOOK_ENTRY_PRODUCT_FIELD as PRODUCT,
  PRICEBOOK_ENTRY_SELLING_MODEL_FIELD as SELLING_MODEL,
  PRICEBOOK_OBJECT,
  syncMatchKeyOf,
  type SyncObjectConfig,
} from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import { replacementCurrency, type RunCurrencies } from '../../core/common/recordCurrencies.js';
import { recordsHeldByKey, tellsItsCurrency } from '../../core/common/recordsHeldByKey.js';
import {
  StandardAmounts,
  type StandardAmountsTaken,
} from '../../core/common/standardPriceAmounts.js';
import type { RecordsStoodFor } from './createOnlyKept.js';
import type { MatchKeyResolution } from './syncMatchKeys.js';
import { pricesUpdatedBy } from './pricesUpdated.js';
import { settleSyncPrices, type StandardPricebooks } from './syncPrices.js';
import { targetKeyOf } from './SyncSimulation.js';
import {
  matchKeyFieldsOf,
  type MatchKeyField,
  type TargetWriteFields,
} from './targetWriteFields.js';

/** What a price names, each by the lookup that names it. */
export const PRICE_PARENTS = [
  { object: 'Product2', field: PRODUCT },
  { object: PRICEBOOK_OBJECT, field: BOOK },
  { object: 'ProductSellingModel', field: SELLING_MODEL },
] as const;

const LOOKUPS: readonly MatchKeyField[] = PRICE_PARENTS.map(({ field }) => ({
  name: field,
  kind: 'reference',
}));

/**
 * The prices past which a gate does not ask the target for them: a request
 * per 200 products of a book, before the first write of a run that asks
 * again. It counts them all to write, as it did.
 */
export const PRICES_ASKED_AT_THE_GATE = 20_000;

type Row = Readonly<Record<string, unknown>>;

/** An id by its first fifteen characters, which name the record in either form. */
const idKey = (id: string): string => id.slice(0, 15);

const isId = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** Whether a run sends the rows of an object as it reads them. */
const sendsAsRead = (object: SyncObjectConfig): boolean =>
  object.fieldMappings.length === 0 &&
  object.addOnFields.length === 0 &&
  object.transformRules.length === 0;

/** What the target holds of the prices a run would create, each statement asked once. */
export class PricesHeld {
  private readonly answers = new Map<string, ReturnType<SoqlQuery>>();
  /** The products and books the run would create, which the target prices nothing of. */
  private readonly made = new Set<string>();
  private readonly standard: StandardAmounts;

  /**
   * @param runningUser - The id of the user the run writes as: in whose
   *   currency a price sent with none goes in.
   */
  constructor(
    private readonly query: (soql: string) => Promise<readonly unknown[]>,
    runningUser?: () => Promise<string | undefined>,
  ) {
    this.standard = new StandardAmounts({
      query: (soql) => this.once(soql),
      ...(runningUser ? { runningUser } : {}),
    });
  }

  /** A record a simulation would create, under the id its rows name it by. */
  noteMade(id: string): void {
    this.made.add(idKey(id));
  }

  /**
   * The target's price of each of `payloads`, by its place, for those it
   * holds one of; or why it would not say.
   *
   * @param stoodFor - Of a simulation, the target's records its lookups stand for.
   */
  async of(
    payloads: readonly Row[],
    target: Pick<TargetWriteFields, 'fields'> | null | undefined,
    stoodFor?: RecordsStoodFor,
  ): Promise<{ held: ReadonlyMap<number, string> } | { unread: string }> {
    const fields = target?.fields && new Set(target.fields.map(({ name }) => name));
    const places = payloads.flatMap((payload, at) =>
      [payload[PRODUCT], payload[BOOK]].every((id) => isId(id) && !this.made.has(idKey(id))) &&
      tellsItsCurrency(payload, fields)
        ? [at]
        : [],
    );
    const held = new Map<number, string>();
    if (places.length === 0) return { held };
    const asked = places.map((at) => ({ key: undefined, values: payloads[at] }));
    try {
      const rows = stoodFor ? await stoodFor.settled(asked, LOOKUPS) : asked;
      // Its product or its book not read, a price is not one the target lacks.
      const unread = stoodFor?.unreadOf(PRICE_PARENTS.map(({ object }) => object));
      if (unread !== undefined) return { unread };
      const ids = await recordsHeldByKey(
        this.once,
        PRICEBOOK_ENTRY_OBJECT,
        rows.map(({ values }) => ({ ...values })),
        fields,
      );
      ids.forEach((id, k) => {
        if (id !== undefined) held.set(places[k], id);
      });
      return { held };
    } catch (err: unknown) {
      return { unread: extractErrorMessage(err) };
    }
  }

  /**
   * Of the prices a simulation counts written, how many of those that use the
   * standard price would go at the amount the target holds it at, changed in
   * place as the run changes them; and why where the target would not say.
   *
   * @param payloads - The rows it counts written, the standard prices among them.
   * @param told.named - A row with its product and its book as `stoodFor` knows
   *   them; as it is, otherwise.
   * @param told.updatedBy - What finds the record a row updates, and those a
   *   match on fields `found` ({@link pricesUpdatedBy}); the one of its `Id`,
   *   otherwise.
   */
  async atStandard(
    payloads: readonly Record<string, unknown>[],
    target: Pick<TargetWriteFields, 'fields'> | null | undefined,
    stoodFor?: RecordsStoodFor,
    {
      named = (payload) => payload,
      updatedBy,
      found,
    }: {
      named?: (payload: Record<string, unknown>) => Row;
      updatedBy?: Pick<SyncObjectConfig, 'operation' | 'externalIdField'>;
      found?: ReadonlyMap<object, string>;
    } = {},
  ): Promise<StandardAmountsTaken> {
    const fields = target?.fields && new Set(target.fields.map(({ name }) => name));
    this.standard.plan(payloads);
    return this.standard.take(PRICEBOOK_ENTRY_OBJECT, payloads, {
      ...(fields ? { fields } : {}),
      ...(updatedBy ? { idsOf: pricesUpdatedBy(updatedBy, target, this.once, found) } : {}),
      named: async (prices) => {
        const asked = prices.map((price) => ({ key: undefined, values: named(price) }));
        const rows = stoodFor ? await stoodFor.settled(asked, LOOKUPS) : asked;
        const unread = stoodFor?.unreadOf(PRICE_PARENTS.map(({ object }) => object));
        if (unread !== undefined) throw new Error(unread);
        // Of a product the run would create, the target holds no price.
        return rows.map(({ values }) =>
          isId(values[PRODUCT]) && this.made.has(idKey(values[PRODUCT])) ? {} : values,
        );
      },
    });
  }

  private readonly once: SoqlQuery = (soql) => {
    const asked =
      this.answers.get(soql) ??
      this.query(soql).then((rows) => rows as ReadonlyArray<Record<string, unknown>>);
    this.answers.set(soql, asked);
    return asked;
  };
}

/** What a simulation says of `linked` prices of the target's own; nothing for none. */
export function pricesLinkedNotes(linked: number, unread?: string): string[] {
  if (unread !== undefined) {
    return [
      'The prices the target holds already could not be read, so one of them is counted here ' +
        `among the records to create, where the run links it. ${unread}`,
    ];
  }
  if (linked === 0) return [];
  return [
    `LINKED_TO_EXISTING: ${linked} price(s) of a product the target already prices in that price ` +
      'book: it refuses a second one (DUPLICATE_VALUE), and the run links each to the price the ' +
      'target holds, which keeps its amount.',
  ];
}

/** The line a gate prints of the prices it told linked; none for none. */
export function pricesLinkedCheckLines({ pricesLinked = 0 }: { pricesLinked?: number }): string[] {
  if (pricesLinked === 0) return [];
  return [
    `  not counted: ${pricesLinked} ${PRICEBOOK_ENTRY_OBJECT} record(s) of a product the target ` +
      'already prices in that price book: the run links each to the price the target holds, ' +
      'which keeps its amount',
  ];
}

/** What {@link pricesLinkedAtTheGate} reads. */
export interface PricesAtTheGate {
  /** The objects in the order the run writes them. */
  ordered: readonly SyncObjectConfig[];
  /** Whether an object is left out, or holds rows back. */
  leftOut: (objectApiName: string) => boolean;
  /** The records of an object an earlier run copied, by the first fifteen characters of their id. */
  copied: (objectApiName: string) => ReadonlySet<string> | undefined;
  /** What earlier runs wrote, by source id. */
  earlier?: ReadonlyMap<string, string>;
  standardPricebooks: () => Promise<StandardPricebooks | undefined>;
  currencies: () => Promise<RunCurrencies | undefined>;
  describe: (objectApiName: string) => Promise<TargetWriteFields | undefined>;
  /** The rows of an object, as the run reads them; absent where the gate reads none. */
  read?: (object: SyncObjectConfig) => Promise<ReadonlyArray<Record<string, unknown>>>;
  /** Finds the target's records of an object by its key. */
  matchKeys?: (input: {
    objectApiName: string;
    fields: readonly MatchKeyField[];
    rows: readonly Record<string, unknown>[];
  }) => Promise<MatchKeyResolution>;
  held: PricesHeld;
}

/** Of an object of the run, the target's record each of its rows stands for; undefined where the rows cannot tell. */
async function foundInTheTarget(
  object: SyncObjectConfig,
  rows: ReadonlyArray<Record<string, unknown>>,
  { describe, matchKeys }: PricesAtTheGate,
): Promise<ReadonlyMap<string, string> | undefined> {
  const named = rows.filter((row) => isId(row['Id']));
  const single = targetKeyOf(object);
  const key = syncMatchKeyOf(object) ?? (single === null ? undefined : [single]);
  if (!key) return new Map();
  if (key.length === 1 && key[0].toLowerCase() === 'id') {
    return new Map(named.map((row) => [idKey(String(row['Id'])), String(row['Id'])]));
  }
  if (!sendsAsRead(object) || !matchKeys) return undefined;
  const target = await describe(object.objectApiName);
  if (!target) return undefined;
  const fields = matchKeyFieldsOf(target, key, object.excludedFields);
  if ('cause' in fields) return undefined;
  const { rows: outcomes } = await matchKeys({
    objectApiName: object.objectApiName,
    fields: fields.fields,
    rows: named,
  });
  return new Map(
    outcomes.flatMap((outcome, at) =>
      'found' in outcome ? [[idKey(String(named[at]['Id'])), outcome.found] as const] : [],
    ),
  );
}

/**
 * Of the prices a run's gate counts to write, those the run links to one the
 * target holds: of a product and a book the target has as the run starts,
 * matched on their key, copied by an earlier run or named by the same id.
 * Undefined where the rows cannot tell — nothing is read on a delta
 * configuration, a mapping or a rule may change what is sent, an object is
 * left out or holds rows back, the target would not answer — and past
 * {@link PRICES_ASKED_AT_THE_GATE}: the gate then counts them all.
 */
export async function pricesLinkedAtTheGate(input: PricesAtTheGate): Promise<number | undefined> {
  const { ordered, leftOut, copied, earlier, read, held } = input;
  const named = (name: string): SyncObjectConfig | undefined =>
    ordered.find(({ objectApiName }) => objectApiName === name);
  const prices = named(PRICEBOOK_ENTRY_OBJECT);
  if (!prices || (prices.operation !== 'insert' && prices.operation !== 'upsert')) return undefined;
  if (!read || !sendsAsRead(prices)) return undefined;
  if ([PRICEBOOK_ENTRY_OBJECT, ...PRICE_PARENTS.map(({ object }) => object)].some(leftOut)) {
    return undefined;
  }
  try {
    const kept = copied(PRICEBOOK_ENTRY_OBJECT);
    const rows = (await read(prices)).filter(
      (row) => !isId(row['Id']) || kept?.has(idKey(row['Id'])) !== true,
    );
    if (rows.length === 0) return 0;
    if (rows.length > PRICES_ASKED_AT_THE_GATE) return undefined;
    const standard = await input.standardPricebooks();
    const currencies = rows.some((row) => isId(row[CURRENCY]))
      ? await input.currencies()
      : undefined;
    const written = settleSyncPrices(
      PRICEBOOK_ENTRY_OBJECT,
      {
        records: rows,
        sources: rows,
        sourceIds: rows.map((row) => (isId(row['Id']) ? row['Id'] : undefined)),
      },
      standard,
      currencies,
    ).records;
    // Found by a key of its own, a price is updated.
    const updated = await foundInTheTarget(prices, written, input);
    if (!updated) return undefined;
    /** The target's id of each record a price names, or none for one the run creates. */
    const there = new Map<string, string | undefined>();
    for (const { object } of PRICE_PARENTS) {
      const parent = named(object);
      if (!parent || parent.operation === 'delete') continue;
      const parents = await read(parent);
      const found = await foundInTheTarget(parent, parents, input);
      if (!found) return undefined;
      for (const row of parents) {
        if (isId(row['Id'])) there.set(idKey(row['Id']), found.get(idKey(row['Id'])));
      }
    }
    for (const [id, copy] of earlier ?? []) there.set(idKey(id), copy);
    if (standard) there.set(idKey(standard.source), standard.target);
    const target = await input.describe(PRICEBOOK_ENTRY_OBJECT);
    const payloads = written.flatMap((row) => {
      if (isId(row['Id']) && updated.has(idKey(row['Id']))) return [];
      const payload = { ...row };
      for (const { field } of PRICE_PARENTS) {
        const id = row[field];
        if (isId(id) && there.has(idKey(id))) payload[field] = there.get(idKey(id));
      }
      const currency = row[CURRENCY];
      if (currencies && typeof currency === 'string' && !currencies.target.active.has(currency)) {
        payload[CURRENCY] = replacementCurrency(undefined, currencies.target)?.to;
      }
      return [payload];
    });
    const answer = await held.of(payloads, target);
    return 'unread' in answer ? undefined : answer.held.size;
  } catch {
    // A read that fails is the run's to meet at that object: here, the gate
    // counts every price it reads.
    return undefined;
  }
}
