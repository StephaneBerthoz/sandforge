/**
 * What earlier runs did of the fields a run finds the target's records by.
 *
 * A run that anonymizes writes as read what it matches on, and replaces what
 * the other fields hold of a person: an opportunity's name, in a run that
 * matches on an External ID, or inserts. Matched on that name afterwards, the
 * next run finds none of the copies whose name changed, and would write each a
 * second time. Two answers:
 *
 * - a text an earlier run of the same configuration that anonymized matched
 *   on is left as read still, so that the configuration may go back to it
 *   ({@link EarlierKeys.matchedBefore}); a field a rule names, an email, is
 *   anonymized as it always was once nothing matches on it;
 * - a run is refused, and its simulation, before it writes anything, when the
 *   copy an earlier run made of one of its records no longer holds the
 *   source's value in its key, and no other record of the target does
 *   ({@link EarlierKeys.refusalOf}): told from the copies themselves, read in
 *   the target, for the records the runs' files name alone.
 *
 * Read from the files the runs keep on this machine: a run made elsewhere, or
 * whose file is gone, is not known. Names of fields, counts and files are all
 * that is said.
 */

import { sanitizeSoqlObjectName, type SyncConfig, type SyncObjectConfig } from '@sandforge/shared';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import type { EarlierRuns } from './earlierRunOpen.js';
import { syncMatchedOn } from './syncAnonymization.js';
import {
  createdCount,
  deletedCount,
  matchedFieldsOf,
  overwrittenCount,
  sameTargetOrg,
  syncRemovalPlan,
  type SyncRunKept,
} from './SyncRunCreations.js';
import { MatchKeyReadCancelled, keyPartOf, resolveMatchKeys } from './syncMatchKeys.js';
import { keyBatches } from './SyncSimulation.js';
import {
  matchKeyFieldsOf,
  type MatchKeyField,
  type TargetWriteFields,
} from './targetWriteFields.js';

/** The code a run is refused with when an earlier one anonymized the key of an upsert. */
export const SYNC_KEY_ANONYMIZED = 'SYNC_KEY_ANONYMIZED';

/** What {@link EarlierKeys} reads the target through, and the runs kept before. */
export interface EarlierKeysReads {
  runs: EarlierRuns;
  /** A statement over the target, every page of it. */
  query: (soql: string) => Promise<readonly unknown[]>;
  /** The run's cancel, asked before each read of the target. */
  cancelled?: () => boolean;
}

type Row = Readonly<Record<string, unknown>>;

/** The copy of a source record, in a run that wrote fields of the key with values of its own. */
export interface CopyRewritten {
  copy: string;
  run: SyncRunKept;
  /** The fields of the key it did. */
  fields: readonly string[];
}

/** The fields an upsert finds the target's records by; none by id, nor for another operation. */
function keyOf(object: SyncObjectConfig): readonly string[] | undefined {
  const key = [syncMatchedOn(object)].flat();
  return object.operation === 'upsert' && !key.includes('Id') ? key : undefined;
}

/** A record's id as two are compared: its first fifteen characters, in their case. */
const idKey = (id: string): string => id.slice(0, 15);

/** The fields a run gave values of its own in, of an object, in lower case. */
function rewrittenBy(run: SyncRunKept, objectApiName: string): ReadonlySet<string> {
  const { anonymized = [], shortTexts = [] } = run.notAsRead?.[objectApiName] ?? {};
  return new Set([...anonymized, ...shortTexts].map((name) => name.toLowerCase()));
}

/** Whether some of what a run wrote of an object is still there to take back. */
function stillWritten(run: SyncRunKept, objectApiName: string): boolean {
  return [...syncRemovalPlan(run), ...(run.overwritten ?? [])].some(
    (object) => object.objectApiName === objectApiName && object.ids.length > 0,
  );
}

/** A row's value of a field, whatever the case it is named in. */
function valueOf(row: Row, field: string): unknown {
  if (row[field] !== undefined) return row[field];
  const key = field.toLowerCase();
  const name = Object.keys(row).find((each) => each.toLowerCase() === key);
  return name === undefined ? undefined : row[name];
}

/** Whether two rows hold the same value in each of the fields, as the org compares it. */
function sameIn(fields: readonly MatchKeyField[], a: Row, b: Row): boolean {
  return fields.every(
    ({ name, kind }) =>
      keyPartOf(kind, valueOf(a, name))?.compared === keyPartOf(kind, valueOf(b, name))?.compared,
  );
}

/** What the runs kept before a run say of the fields it matches on. */
export class EarlierKeys {
  private listed: Promise<readonly SyncRunKept[]> | undefined;

  /** @param config - The configuration the run is of. */
  constructor(
    private readonly config: Pick<SyncConfig, 'id' | 'sourceOrgId'>,
    private readonly reads: EarlierKeysReads,
  ) {}

  /** The runs between the two orgs, the first one first; none when their folder cannot be read. */
  private runs(): Promise<readonly SyncRunKept[]> {
    const { runs } = this.reads;
    return (this.listed ??= runs.list().then(
      (kept) =>
        kept
          .filter(
            (run) => run.sourceOrgId === this.config.sourceOrgId && sameTargetOrg(runs.target, run),
          )
          .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)),
      (): SyncRunKept[] => [],
    ));
  }

  /**
   * By object, the fields an earlier run of this configuration that
   * anonymized found the target's records by, and wrote as read, which this
   * one no longer matches on. Not those of a run taken back since, nor an
   * External ID left beside an operation that matches on none, which the run
   * kept in its file all the same.
   *
   * @param objects - The objects the run writes, as it writes them.
   */
  async matchedBefore(
    objects: readonly SyncObjectConfig[],
  ): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const before = new Map<string, ReadonlySet<string>>();
    const runs = (await this.runs()).filter((run) => run.configId === this.config.id);
    for (const object of objects) {
      const { objectApiName } = object;
      const now = new Set([syncMatchedOn(object)].flat().map((field) => field.toLowerCase()));
      const leftBeside = object.externalIdField?.toLowerCase();
      const fields = new Set<string>();
      for (const run of runs) {
        const rewritten = rewrittenBy(run, objectApiName);
        if (rewritten.size === 0 || !stillWritten(run, objectApiName)) continue;
        const wroteOver = run.overwritten?.some((o) => o.objectApiName === objectApiName) === true;
        for (const name of matchedFieldsOf(run.matchFields?.[objectApiName])) {
          const field = name.toLowerCase();
          if (field === 'id' || now.has(field) || rewritten.has(field)) continue;
          if (field === leftBeside && !wroteOver) continue;
          fields.add(field);
        }
      }
      if (fields.size > 0) before.set(objectApiName, fields);
    }
    return before;
  }

  /**
   * Whether an earlier run wrote records with values of its own in a field an
   * upsert of the object matches on, whichever they are: what is worth reading
   * its rows for ({@link refusalOf}).
   */
  async rewroteKeyOf(object: SyncObjectConfig): Promise<boolean> {
    const key = keyOf(object);
    if (!key) return false;
    return (await this.runs()).some((run) => {
      const rewritten = rewrittenBy(run, object.objectApiName);
      return run.copies !== undefined && key.some((field) => rewritten.has(field.toLowerCase()));
    });
  }

  /**
   * Why an upsert of these rows is refused: earlier runs copied some of them
   * and wrote the fields it matches on with values of their own, so that it
   * would find none of those copies and write each a second time. Undefined
   * when it finds them all, when a copy is gone, or when another record of the
   * target holds the row's key: written over, not doubled.
   *
   * @param rows - The rows as the write sends them.
   * @param sources - The rows as the source holds them, in the same order.
   * @param describe - The target's describe of the object, asked for when some
   *   of the rows have such a copy.
   */
  async refusalOf(
    object: SyncObjectConfig,
    rows: readonly Row[],
    sources: readonly Row[],
    describe: () => Promise<TargetWriteFields | null | undefined>,
  ): Promise<string | undefined> {
    const lost = [...(await this.lostAmong(object, rows, sources, describe)).values()];
    if (lost.length === 0) return undefined;
    const fields = [...new Set(lost.flatMap((copy) => copy.fields))];
    return this.wordsOf(object.objectApiName, fields, lost);
  }

  /**
   * Of the rows of an upsert, by the first fifteen characters of their source
   * id, the copies an earlier run made that the key no longer finds: what
   * {@link refusalOf} refuses, and a Real-Time session leaves unwritten one by
   * one.
   */
  async lostAmong(
    object: SyncObjectConfig,
    rows: readonly Row[],
    sources: readonly Row[],
    describe: () => Promise<TargetWriteFields | null | undefined>,
  ): Promise<ReadonlyMap<string, CopyRewritten>> {
    const lost = new Map<string, CopyRewritten>();
    const key = keyOf(object);
    if (!key) return lost;
    const rowOf = new Map<string, Row>();
    for (const [at, { Id: id }] of sources.entries()) {
      if (typeof id === 'string') rowOf.set(idKey(id), rows[at] ?? {});
    }
    const copies = await this.copiesRewritten(object.objectApiName, key, rowOf);
    if (copies.size === 0) return lost;
    const target = await describe();
    const described = target && matchKeyFieldsOf(target, key);
    if (!described || 'cause' in described) return lost;
    const { fields } = described;
    // A row whose key is empty now finds nothing and creates nothing: the
    // write holds it back itself (`MATCH_KEY_EMPTY`), and the others go.
    const asked = [...copies].filter(([source]) => {
      const row = rowOf.get(source) ?? {};
      return fields.every(({ name, kind }) => keyPartOf(kind, valueOf(row, name)) !== null);
    });

    const held = await this.held(
      object.objectApiName,
      fields,
      asked.map(([, { copy }]) => copy),
    );
    const heldById = new Map(held.map((row) => [idKey(String(row.Id)), row]));
    for (const [source, copy] of asked) {
      const there = heldById.get(idKey(copy.copy));
      const row = rowOf.get(source) ?? {};
      // A lookup says nothing: the target's names its own record, the row's still the source's.
      const rewritten = fields.filter(
        ({ name, kind }) => kind !== 'reference' && copy.fields.includes(name.toLowerCase()),
      );
      if (there && !sameIn(rewritten, there, row)) {
        lost.set(source, { ...copy, fields: rewritten.map(({ name }) => name) });
      }
    }
    for (const source of await this.heldElsewhere(object.objectApiName, fields, lost, rowOf)) {
      lost.delete(source);
    }
    return lost;
  }

  /**
   * Of the source records whose copy lost their key, those another record of
   * the target holds the key of: it is the one written over, and nothing is
   * written twice. Found as an upsert matched on fields finds its records, by
   * key: compared with one another, sixteen thousand rows and as many records
   * held the processor most of a minute.
   *
   * A lookup of the key is asked for as the write sends it, by the copy of the
   * record it names. One no run copied is asked for as it is, which only a
   * target that holds that very record answers: a record of the same name
   * under another parent is not the row's.
   */
  private async heldElsewhere(
    objectApiName: string,
    fields: readonly MatchKeyField[],
    lost: ReadonlyMap<string, CopyRewritten>,
    rowOf: ReadonlyMap<string, Row>,
  ): Promise<string[]> {
    /** The records of each key, asked for once however many hold it. */
    const byKey = new Map<string, { row: Row; sources: string[] }>();
    const copyOf = fields.some(({ kind }) => kind === 'reference')
      ? await this.copyByRecord()
      : new Map<string, string>();
    for (const source of lost.keys()) {
      const from = rowOf.get(source) ?? {};
      const row = Object.fromEntries(
        fields.map(({ name, kind }) => {
          const value = valueOf(from, name);
          const copy =
            kind === 'reference' && typeof value === 'string' && copyOf.get(idKey(value));
          return [name, copy || value];
        }),
      );
      const key = JSON.stringify(
        fields.map(({ name, kind }) => keyPartOf(kind, row[name])?.compared ?? null),
      );
      const same = byKey.get(key);
      if (same) same.sources.push(source);
      else byKey.set(key, { row, sources: [source] });
    }
    if (byKey.size === 0) return [];
    const asked = [...byKey.values()];
    const { query, cancelled } = this.reads;
    const { rows } = await resolveMatchKeys({
      objectApiName,
      fields,
      rows: asked.map(({ row }) => row),
      query,
      ...(cancelled ? { cancelled } : {}),
    });
    return asked.flatMap(({ sources }, at) => ('notFound' in rows[at] ? [] : sources));
  }

  /** Every record the runs copied, by its source id, with the copy the last of them wrote. */
  private async copyByRecord(): Promise<ReadonlyMap<string, string>> {
    const copyOf = new Map<string, string>();
    for (const run of await this.runs()) {
      for (const [source, copy] of Object.entries(run.copies ?? {}))
        copyOf.set(idKey(source), copy);
    }
    return copyOf;
  }

  /**
   * Of the rows, by source id, the copy the last run that wrote it made with
   * values of its own in fields of the key.
   */
  private async copiesRewritten(
    objectApiName: string,
    key: readonly string[],
    rows: ReadonlyMap<string, Row>,
  ): Promise<ReadonlyMap<string, CopyRewritten>> {
    const copies = new Map<string, CopyRewritten>();
    if (rows.size === 0) return copies;
    for (const run of await this.runs()) {
      if (!run.copies) continue;
      const rewritten = rewrittenBy(run, objectApiName);
      const fields = key.map((field) => field.toLowerCase()).filter((name) => rewritten.has(name));
      for (const [source, copy] of Object.entries(run.copies)) {
        const of = idKey(source);
        if (!rows.has(of)) continue;
        if (fields.length > 0) copies.set(of, { copy, run, fields });
        else copies.delete(of);
      }
    }
    return copies;
  }

  /** The target's records of these ids, each with its key. */
  private async held(
    objectApiName: string,
    fields: readonly MatchKeyField[],
    ids: readonly string[],
  ): Promise<Row[]> {
    const object = sanitizeSoqlObjectName(objectApiName);
    const names = ['Id', ...fields.map(({ name }) => name)].map(assertSoqlIdentifier).join(', ');
    const rows: Row[] = [];
    for (const batch of keyBatches([...new Set(ids)])) {
      if (this.reads.cancelled?.()) throw new MatchKeyReadCancelled(objectApiName);
      const list = batch.map((value) => `'${sanitizeSoqlValue(value)}'`).join(', ');
      const answer = await this.reads.query(`SELECT ${names} FROM ${object} WHERE Id IN (${list})`);
      for (const row of answer) rows.push(row as Row);
    }
    return rows;
  }

  private wordsOf(
    objectApiName: string,
    fields: readonly string[],
    lost: readonly CopyRewritten[],
  ): string {
    const { runs } = this.reads;
    const byRun = new Map(lost.map(({ run }) => [run.runId, run]));
    const files = [...byRun.keys()].map((runId) => runs.pathOf(runId));
    const waysOut = [...byRun.values()].map((run) =>
      runs.wayOut(
        runs.pathOf(run.runId),
        new Set(['unpaired']),
        run.end === undefined
          ? undefined
          : { inHistory: createdCount(run) + overwrittenCount(run) + deletedCount(run) > 0 },
      ),
    );
    const one = lost.length === 1;
    return (
      `${lost.length} ${objectApiName} record${one ? '' : 's'} an earlier run copied and ` +
      `anonymized (${files.join(', ')}) no longer ${one ? 'holds' : 'hold'} the source's value ` +
      `in ${fields.join(', ')}: matched on it, ${one ? 'it' : 'each'} would be written a second ` +
      `time. Match ${objectApiName} on a field no run anonymizes, such as an External ID; or ` +
      `${waysOut.join(', and ')}, then run again.`
    );
  }
}
