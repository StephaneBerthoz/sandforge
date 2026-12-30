import type { RehearsedRow, RehearsedUpdate } from './RehearsalWriter.js';

/**
 * Up to this many rows, a rehearsal sends every row the run would create:
 * one Collections request holds 200, and a small clone is judged whole.
 */
export const EVERY_ROW_UP_TO = 200;

/**
 * Up to this many updates, a rehearsal sends every update the run would make
 * after its inserts: a composite call holds 25 subrequests, of which five
 * Collections requests at most and the update that rolls it back, so 19
 * updates fit in any call.
 */
export const EVERY_UPDATE_UP_TO = 19;

/** Whether a field of a row gives it a value: a field left empty is a different shape. */
function populated(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/**
 * What a row is judged as: its object, the record type it goes in with, and
 * the fields it gives a value. Two rows of the same shape meet the same
 * required fields, the same picklists of the same record type and, mostly,
 * the same rules; one of them stands for both.
 */
export function shapeOf(row: Pick<RehearsedRow, 'objectApiName' | 'fields'>): string {
  const recordType = row.fields['RecordTypeId'];
  const fields = Object.keys(row.fields)
    .filter((name) => name !== 'attributes' && populated(row.fields[name]))
    .sort();
  return [
    row.objectApiName,
    typeof recordType === 'string' ? recordType : '',
    fields.join(','),
  ].join('|');
}

/** The rows a rehearsal judges, and how many of the run's rows each stands for. */
export interface RehearsalSample {
  rows: RehearsedRow[];
  /** By `seq`, the rows of the run of the same shape, itself included. */
  standsFor: Map<number, number>;
  /** The `seq` of the row that stands for one of the run: itself up to {@link EVERY_ROW_UP_TO} rows. */
  standInOf: (seq: number) => number;
}

/**
 * The rows to rehearse: every row when the run creates {@link EVERY_ROW_UP_TO}
 * or fewer, one row per shape ({@link shapeOf}) otherwise — the first a call
 * can carry, which the rows after it are most like in what they name.
 *
 * @param cannotGo - By `seq`, the rows no call can carry. One stands for its
 *   shape when the shape has no other: picked as the first of it, it left the
 *   rows a call can carry without a verdict.
 */
export function sampleOf(
  rows: readonly RehearsedRow[],
  cannotGo: ReadonlySet<number> = new Set(),
): RehearsalSample {
  if (rows.length <= EVERY_ROW_UP_TO) {
    return {
      rows: [...rows],
      standsFor: new Map(rows.map((row) => [row.seq, 1])),
      standInOf: (seq) => seq,
    };
  }
  const shapes = new Map<string, { row: RehearsedRow; rows: number }>();
  const shapeOfRow = new Map<number, { row: RehearsedRow }>();
  for (const row of rows) {
    const shape = shapeOf(row);
    const chosen = shapes.get(shape) ?? { row, rows: 0 };
    shapes.set(shape, chosen);
    shapeOfRow.set(row.seq, chosen);
    chosen.rows++;
    if (cannotGo.has(chosen.row.seq) && !cannotGo.has(row.seq)) chosen.row = row;
  }
  const chosen = [...shapes.values()];
  return {
    rows: chosen.map(({ row }) => row),
    standsFor: new Map(chosen.map((shape) => [shape.row.seq, shape.rows])),
    standInOf: (seq) => shapeOfRow.get(seq)?.row.seq ?? seq,
  };
}

/**
 * What an update is judged as: its object, the fields it sets and, for a
 * status given back, the status — an order activated meets other rules than
 * one cancelled.
 */
export function updateShapeOf(update: Pick<RehearsedUpdate, 'objectApiName' | 'fields'>): string {
  const status = update.fields['Status'];
  return [
    update.objectApiName,
    Object.keys(update.fields).sort().join(','),
    typeof status === 'string' ? status : '',
  ].join('|');
}

/** The updates a rehearsal judges, and how many of the run's updates each stands for. */
export interface UpdateSample<T> {
  updates: T[];
  /** By the update's `seq`, the updates of the run of the same shape, itself included. */
  standsFor: Map<number, number>;
}

/**
 * The updates to rehearse, of those a rehearsal can send: every one when
 * there are {@link EVERY_UPDATE_UP_TO} or fewer, one per shape
 * ({@link updateShapeOf}) otherwise — the first the run would make.
 */
export function sampleOfUpdates<
  T extends Pick<RehearsedUpdate, 'seq' | 'objectApiName' | 'fields'>,
>(updates: readonly T[]): UpdateSample<T> {
  if (updates.length <= EVERY_UPDATE_UP_TO) {
    return { updates: [...updates], standsFor: new Map(updates.map((u) => [u.seq, 1])) };
  }
  const firstOfShape = new Map<string, T>();
  const standsFor = new Map<number, number>();
  for (const update of updates) {
    const shape = updateShapeOf(update);
    const first = firstOfShape.get(shape);
    if (first) {
      standsFor.set(first.seq, (standsFor.get(first.seq) ?? 1) + 1);
      continue;
    }
    firstOfShape.set(shape, update);
    standsFor.set(update.seq, 1);
  }
  return { updates: [...firstOfShape.values()], standsFor };
}

/** How the rows the run creates name one another. */
export interface RowFamily {
  /** Every row the run creates, by `seq`. */
  bySeq: ReadonlyMap<number, RehearsedRow>;
  /** By `seq`, the rows a row names: the records the run creates that it needs before it. */
  parents: ReadonlyMap<number, readonly number[]>;
  /**
   * By `seq`, how far a row is from the rows that name none: 0 for those, one
   * more than its furthest parent otherwise. A row goes in a later request of
   * a call than every row it names.
   */
  levels: ReadonlyMap<number, number>;
  /**
   * By `seq`, the person accounts among the rows whose contact a row names:
   * the contact the platform writes with the account, which the run never
   * sends. The account is among the row's parents, and its call reads the
   * contact once the account is in (`contactReadsOf`). Absent when no row
   * names one.
   */
  personContactsNamed?: ReadonlyMap<number, readonly number[]>;
}

/**
 * How the rows name one another, through the placeholder ids their lookups
 * hold. A row only ever names a record created before it — the executor
 * leaves a lookup to one it has not written yet empty, and fills it in after
 * — so the rows can be walked in order.
 *
 * A row that names the contact the platform writes with a person account the
 * run creates names that account: the contact is there once the account is.
 *
 * @param rowOf - The row a value stands for, when it is a placeholder.
 * @param contactOf - The person account whose contact a value stands for,
 *   when it is the placeholder of one.
 */
export function familyOf(
  rows: readonly RehearsedRow[],
  rowOf: (value: unknown) => RehearsedRow | undefined,
  contactOf: (value: unknown) => RehearsedRow | undefined = () => undefined,
): RowFamily {
  const bySeq = new Map(rows.map((row) => [row.seq, row]));
  const parents = new Map<number, number[]>();
  const levels = new Map<number, number>();
  const personContactsNamed = new Map<number, number[]>();
  for (const row of [...rows].sort((a, b) => a.seq - b.seq)) {
    const named = new Set<number>();
    const contacts = new Set<number>();
    for (const value of Object.values(row.fields)) {
      const parent = rowOf(value);
      if (parent && parent.seq !== row.seq) named.add(parent.seq);
      const account = parent ? undefined : contactOf(value);
      if (account && account.seq !== row.seq && bySeq.has(account.seq)) {
        named.add(account.seq);
        contacts.add(account.seq);
      }
    }
    const own = [...named].sort((a, b) => a - b);
    parents.set(row.seq, own);
    if (contacts.size > 0)
      personContactsNamed.set(
        row.seq,
        [...contacts].sort((a, b) => a - b),
      );
    levels.set(
      row.seq,
      own.reduce((most, seq) => Math.max(most, (levels.get(seq) ?? 0) + 1), 0),
    );
  }
  return {
    bySeq,
    parents,
    levels,
    ...(personContactsNamed.size > 0 ? { personContactsNamed } : {}),
  };
}

/**
 * What a row refused for a record the target holds stands for: the record
 * its refusal named, or — when that record is one the same call created, and
 * rolled back — the row that created it.
 */
export type LinkedTo = { id: string } | { seq: number };

/**
 * The family once some rows are known to be linked: a row the target refused
 * for a record it holds stands no more as a parent — what hangs from it goes
 * to that record — or, linked to a row that holds the value it collided
 * with, gives its place to that row. Levels are counted again.
 *
 * @param linked - By `seq`, what each linked row stands for.
 */
export function familyWithLinks(
  family: RowFamily,
  linked: ReadonlyMap<number, LinkedTo>,
): RowFamily {
  if (linked.size === 0) return family;
  const parents = new Map<number, number[]>();
  for (const [seq, own] of family.parents) {
    const kept = new Set<number>();
    for (const parent of own) {
      const standIn = linked.get(parent);
      if (standIn === undefined) kept.add(parent);
      else if ('seq' in standIn && standIn.seq !== seq) kept.add(standIn.seq);
    }
    parents.set(
      seq,
      [...kept].sort((a, b) => a - b),
    );
  }
  // A row only names rows created before it, and a row linked to another
  // gives way to one created before it in the same request: walked in
  // order, every parent's level is known before its children's.
  const levels = new Map<number, number>();
  for (const seq of [...family.bySeq.keys()].sort((a, b) => a - b)) {
    levels.set(
      seq,
      (parents.get(seq) ?? []).reduce(
        (most, parent) => Math.max(most, (levels.get(parent) ?? 0) + 1),
        0,
      ),
    );
  }
  return {
    bySeq: family.bySeq,
    parents,
    levels,
    ...(family.personContactsNamed ? { personContactsNamed: family.personContactsNamed } : {}),
  };
}

/** The rows a row needs before it, nearest first, each once. */
export function ancestorsOf(seq: number, family: Pick<RowFamily, 'parents'>): number[] {
  const seen = new Set<number>();
  const toVisit = [...(family.parents.get(seq) ?? [])];
  for (let next = toVisit.shift(); next !== undefined; next = toVisit.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    toVisit.push(...(family.parents.get(next) ?? []));
  }
  return [...seen];
}

/**
 * The sample with every row its rows name: a row whose lookup points at a
 * record the run creates is judged with that record created before it, in
 * the same transaction, and the record is judged too.
 */
export function withTheirParents(
  sample: readonly RehearsedRow[],
  family: Pick<RowFamily, 'bySeq' | 'parents'>,
): RehearsedRow[] {
  const seqs = new Set<number>();
  for (const row of sample) {
    seqs.add(row.seq);
    for (const ancestor of ancestorsOf(row.seq, family)) seqs.add(ancestor);
  }
  return [...seqs]
    .sort((a, b) => a - b)
    .flatMap((seq) => {
      const row = family.bySeq.get(seq);
      return row ? [row] : [];
    });
}
