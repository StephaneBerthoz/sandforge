/**
 * The prices the target holds already, in the simulation of a clone.
 *
 * A price book prices a product once: a price the target holds is refused,
 * and the run links the one it read to it (`recordsHeldByKey`). Counted to
 * insert, a dry run announced prices no run would write, and lines sent with
 * the list price read, which a run leaves to the price it finds. So the target
 * is asked, before the prices are counted, what the run asks once refused: a
 * product or a book the simulation would link or update has an id of the
 * simulation's own there, and is read by the value the target holds it under.
 */

import { isPricebookEntry, type ForgeGraphNode } from '@sandforge/shared';
import { RecordsStoodFor } from '../../sync/createOnlyKept.js';
import { PRICE_PARENTS, PricesHeld } from '../../sync/pricesHeld.js';
import { matchKeyKindOf } from '../../sync/targetWriteFields.js';
import type { FieldInfo, ForgeProgressEvent } from '../ForgeExecutor.js';
import type { CleanedRecord } from './RecordCleaner.js';
import { requiredLeftEmpty } from './SimulationGaps.js';

type Row = Record<string, unknown>;

type Node = Pick<ForgeGraphNode, 'objectApiName'>;

/** The rows of a node as a run would send them, side by side with what was read. */
interface Rows {
  records: readonly Row[];
  cleaned: ReadonlyArray<Pick<CleanedRecord, 'source'>>;
}

/** What a simulation knows of the rows of a node before it counts them. */
export interface SimulatedRows {
  /** The rows it links by a unique value the target holds, and the field. */
  linkedByTheirValue: ReadonlyMap<Row, string>;
  /** The key the run would upsert them by; none, it inserts. */
  upsertKey?: string;
  /** The target's describe of the object. */
  fields: readonly FieldInfo[];
}

/** A price as its own lookup, to be asked for by the key it would be upserted by. */
const ITSELF = { name: 'Id', kind: 'reference' as const };

/** Which prices of a simulation the target holds. */
export class SimulatedPrices {
  private readonly stoodFor: RecordsStoodFor;
  private readonly held: PricesHeld;
  /** The source ids of the records the target may hold under a value of theirs. */
  private readonly noted = new Set<string>();

  /** @param simulated - The ids the simulation gives the rows it counts; `null` on a real run. */
  constructor(
    query: (soql: string) => Promise<readonly unknown[]>,
    private readonly simulated: { has(id: string): boolean } | null,
  ) {
    this.stoodFor = new RecordsStoodFor(query);
    this.held = new PricesHeld(query);
  }

  /** Note under which value the target may hold each product, price book or price of a node. */
  note(
    { objectApiName }: Node,
    cleaned: Rows['cleaned'],
    records: Rows['records'],
    simulation: SimulatedRows | null,
  ): void {
    if (!simulation) return;
    if (
      !isPricebookEntry(objectApiName) &&
      !PRICE_PARENTS.some(({ object }) => object === objectApiName)
    ) {
      return;
    }
    records.forEach((payload, at) => {
      const field = simulation.linkedByTheirValue.get(payload) ?? simulation.upsertKey;
      const sourceId = cleaned[at]?.source['Id'];
      const described = simulation.fields.find(({ name }) => name === field);
      const key = described && matchKeyKindOf(described);
      if (field === undefined || !key || !('kind' in key) || typeof sourceId !== 'string') return;
      this.stoodFor.note(sourceId, objectApiName, { name: field, ...key }, payload[field]);
      this.noted.add(sourceId);
    });
  }

  /**
   * Of the prices of a round, those a run would link to the target's, by
   * their place, said on the object's line; nothing for another object. A
   * target that would not say is said too, and its prices stay counted.
   */
  async linked(
    { objectApiName }: Node,
    { records, cleaned }: Rows,
    simulation: SimulatedRows | null,
    onProgress: (event: ForgeProgressEvent) => void,
  ): Promise<ReadonlyMap<number, 'held'> | undefined> {
    if (!simulation || !isPricebookEntry(objectApiName)) return undefined;
    const { linkedByTheirValue, upsertKey, fields } = simulation;
    const places = records.flatMap((payload, at) =>
      linkedByTheirValue.has(payload) ||
      requiredLeftEmpty(objectApiName, payload, cleaned[at]?.source ?? {}, fields).length > 0
        ? []
        : [at],
    );
    const asked = places.map((at) => this.asTheTargetNamesIt(records[at], cleaned[at]?.source));
    const answer = await this.held.of(asked, { fields: [...fields] }, this.stoodFor);
    const say = (message: string): void =>
      onProgress({ objectName: objectApiName, status: 'running', progress: 0, message });
    if ('unread' in answer) {
      say(
        `[dry-run] ${objectApiName}: the prices the target holds already could not be read ` +
          `(${answer.unread}), so one of them is counted among the records to insert, where the ` +
          'run links it',
      );
      return undefined;
    }
    const updated = upsertKey === undefined ? undefined : await this.heldUnderTheirKey(cleaned);
    const linked = new Map<number, 'held'>();
    for (const k of answer.held.keys()) {
      if (updated?.has(places[k]) !== true) linked.set(places[k], 'held');
    }
    if (linked.size > 0) {
      const one = linked.size === 1;
      say(
        `[dry-run] ${objectApiName}: ${linked.size} fewer would be inserted, linked to the ` +
          `price${one ? '' : 's'} the target holds of the same product${one ? '' : 's'} in the ` +
          `same price book, which keep${one ? 's its' : ' their'} amount`,
      );
    }
    return linked;
  }

  /**
   * A price naming what the target may hold under a value by the id it was
   * read with, which that value is noted by, and nothing the run would create.
   */
  private asTheTargetNamesIt(payload: Row, source: Row = {}): Row {
    const named = { ...payload };
    for (const { field } of PRICE_PARENTS) {
      const id = payload[field];
      if (typeof id !== 'string' || this.simulated?.has(id) !== true) continue;
      const read = source[field];
      named[field] = typeof read === 'string' && this.noted.has(read) ? read : undefined;
    }
    return named;
  }

  /** The places of the prices the target holds under the key they are upserted by, which it updates. */
  private async heldUnderTheirKey(cleaned: Rows['cleaned']): Promise<ReadonlySet<number>> {
    const settled = await this.stoodFor.settled(
      cleaned.map(({ source }) => ({ key: undefined, values: { Id: source['Id'] } })),
      [ITSELF],
    );
    return new Set(
      settled.flatMap(({ values }, at) => {
        const read = cleaned[at].source['Id'];
        return typeof read === 'string' && this.noted.has(read) && values['Id'] !== undefined
          ? [at]
          : [];
      }),
    );
  }
}
