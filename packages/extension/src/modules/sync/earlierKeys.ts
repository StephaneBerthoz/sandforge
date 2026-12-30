/**
 * What earlier runs did of the fields a run finds the target's records by.
 *
 * A run that anonymizes writes as read what it matches on, and replaces what
 * the other fields hold of a person: an opportunity's name, in a run that
 * matches on an External ID, or inserts. A run that anonymizes nothing makes
 * the emails and phone numbers it does not match on unreachable all the same,
 * unless its configuration keeps them (`syncContactPoints`). Matched on such a
 * field afterwards, the next run finds none of the copies whose value changed,
 * nor of those the target took once without the field, and would write each a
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

import {
  sanitizeSoqlObjectName,
  type ForgeContactPointKind,
  type SyncConfig,
  type SyncObjectConfig,
} from '@sandforge/shared';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { contactPointFieldsOf } from '../forge/stages/ContactPointNeutralizer.js';
import { holdsAnUnreachable } from '../forge/stages/contactPointForms.js';
import type { EarlierRunEnded, EarlierRuns } from './earlierRunOpen.js';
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
import { sameSourceOrg } from './runOrganization.js';
import { keyBatches } from './SyncSimulation.js';
import {
  matchKeyFieldsOf,
  type MatchKeyField,
  type TargetWriteFields,
} from './targetWriteFields.js';

/**
 * The code a run is refused with when an earlier one anonymized the key of an
 * upsert, made the emails or phone numbers it holds unreachable, or left it out.
 */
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

/** Why the copies a run made may not hold the source's value in a field. */
type Rewriting = 'anonymized' | 'unreachable' | 'leftOut';

/** A field of a key a run wrote with values of its own, or left out, as the target names it. */
interface RewrittenField extends MatchKeyField {
  how: Rewriting;
  run: SyncRunKept;
}

/** The copy of a source record, and the fields of the key runs wrote otherwise than the source's. */
export interface CopyRewritten {
  copy: string;
  /** Of a copy lost, those it no longer holds the source's value of. */
  fields: readonly RewrittenField[];
}

/** The target's describe of an object, asked for once a run may have rewritten its key. */
type Describe = () => Promise<TargetWriteFields | null | undefined>;

/** The fields an upsert finds the target's records by; none by id, nor for another operation. */
function keyOf(object: SyncObjectConfig): readonly string[] | undefined {
  const key = [syncMatchedOn(object)].flat();
  return object.operation === 'upsert' && !key.includes('Id') ? key : undefined;
}

/** A record's id as two are compared: its first fifteen characters, in their case. */
const idKey = (id: string): string => id.slice(0, 15);

/** Where the panel lists a run for its removal: see {@link EarlierRunEnded}. */
function endedOf(run: SyncRunKept): EarlierRunEnded {
  const inHistory = createdCount(run) + overwrittenCount(run) + deletedCount(run) > 0;
  if (run.realtime) return { inHistory: false, session: true };
  return run.end === undefined ? undefined : { inHistory };
}

/** The fields a run gave values of its own in, of an object, in lower case. */
function rewrittenBy(run: SyncRunKept, objectApiName: string): ReadonlySet<string> {
  const { anonymized = [], shortTexts = [] } = run.notAsRead?.[objectApiName] ?? {};
  return new Set([...anonymized, ...shortTexts].map((name) => name.toLowerCase()));
}

/** The fields a run wrote rows of an object without, in lower case. */
function leftOutBy(run: SyncRunKept, objectApiName: string): ReadonlySet<string> {
  const { without = [], readMasked = [] } = run.notAsRead?.[objectApiName] ?? {};
  return new Set([...without, ...readMasked].map((name) => name.toLowerCase()));
}

/**
 * Of an object's key, the fields a run made the emails and phone numbers of
 * unreachable if they are contact points, in lower case: not those it matched
 * on, which it writes as read, nor any of a run told to keep them.
 */
function neutralizedBy(
  run: SyncRunKept,
  objectApiName: string,
  key: readonly string[],
): readonly string[] {
  if (run.keepContactPoints === true || !run.copiedOf?.includes(objectApiName)) return [];
  const asRead = new Set(
    matchedFieldsOf(run.matchFields?.[objectApiName]).map((name) => name.toLowerCase()),
  );
  return key.map((field) => field.toLowerCase()).filter((field) => !asRead.has(field));
}

/** What each contact point field of an object holds, by its name in lower case. */
function contactPointsOf(
  target: TargetWriteFields | null | undefined,
): ReadonlyMap<string, ForgeContactPointKind> {
  return new Map(
    contactPointFieldsOf(target?.fields ?? []).map(({ name, kind }) => [name.toLowerCase(), kind]),
  );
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

/**
 * The fields of the key a copy may not hold the source's value in, once a run
 * wrote it: those that run rewrote or left out, those an earlier one left out,
 * and the emails and phone numbers it made unreachable, which a run told to
 * keep them may not have written at all. One this run left out is as the
 * earlier one left it. What the copy holds tells whether they still are.
 *
 * @param before - The copy as the runs before this one left it.
 * @param ofRun - The fields this run wrote with values of its own, or left out.
 */
function writtenLast(
  before: CopyRewritten | undefined,
  copy: string,
  ofRun: readonly RewrittenField[],
): readonly RewrittenField[] {
  if (!before || idKey(before.copy) !== idKey(copy)) return ofRun;
  const howNow = new Map(ofRun.map(({ name, how }) => [name, how]));
  const left = before.fields.filter(({ name, how }) => {
    const now = howNow.get(name);
    return now === undefined ? how !== 'anonymized' : now === 'leftOut';
  });
  if (left.length === 0) return ofRun;
  return [...ofRun.filter(({ name }) => !left.some((field) => field.name === name)), ...left];
}

/** Whether two rows hold the same value in a field, as the org compares it. */
function sameIn({ name, kind }: MatchKeyField, a: Row, b: Row): boolean {
  return (
    keyPartOf(kind, valueOf(a, name))?.compared === keyPartOf(kind, valueOf(b, name))?.compared
  );
}

/** What a refusal says the earlier runs did of the records they copied. */
interface RewrittenWords {
  copied: string;
  /** Of a copy, how it stands to the source's value: "no longer holds", once written over. */
  holds: { one: string; other: string };
  /** What the field to match on instead must be free of. */
  does: string;
}

const NO_LONGER_HOLDS = { one: 'no longer holds', other: 'no longer hold' };
const NEVER_HELD = { one: 'does not hold', other: 'do not hold' };

const REWRITTEN_WORDS: Readonly<Record<Rewriting, RewrittenWords>> = {
  anonymized: {
    copied: 'copied and anonymized',
    holds: NO_LONGER_HOLDS,
    does: 'anonymizes',
  },
  unreachable: {
    copied: 'copied with its emails and phone numbers made unreachable',
    holds: NO_LONGER_HOLDS,
    does: 'makes unreachable',
  },
  leftOut: {
    copied: 'copied without that field',
    holds: NEVER_HELD,
    does: 'leaves out',
  },
};

/** Those words, for what the runs did of the keys of the copies they no longer find. */
function rewrittenWords(hows: ReadonlySet<Rewriting>): RewrittenWords {
  const [only] = hows;
  if (hows.size === 1 && only) return REWRITTEN_WORDS[only];
  return hows.has('leftOut')
    ? {
        copied: 'copied with a field left out, anonymized or made unreachable',
        holds: NEVER_HELD,
        does: 'leaves out or changes',
      }
    : {
        copied: 'copied, anonymized or with its emails and phone numbers made unreachable',
        holds: NO_LONGER_HOLDS,
        does: 'anonymizes or makes unreachable',
      };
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
    const { sourceOrganizationId, sourcesBefore } = runs;
    const source = {
      sourceOrgId: this.config.sourceOrgId,
      ...(sourceOrganizationId !== undefined ? { sourceOrganizationId } : {}),
      ...(sourcesBefore ? { sourcesBefore } : {}),
    };
    return (this.listed ??= runs.list().then(
      (kept) =>
        kept
          .filter((run) => sameSourceOrg(source, run) && sameTargetOrg(runs.target, run))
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
   * upsert of the object matches on, or without it, whichever they are: what
   * is worth reading its rows for ({@link refusalOf}).
   *
   * @param describe - The target's describe of the object, asked for when only
   *   its emails and phone numbers may have been.
   */
  async rewroteKeyOf(object: SyncObjectConfig, describe: Describe): Promise<boolean> {
    const key = keyOf(object);
    if (!key) return false;
    const { objectApiName } = object;
    const runs = (await this.runs()).filter((run) => run.copies !== undefined);
    const named = runs.some((run) => {
      const rewritten = rewrittenBy(run, objectApiName);
      const leftOut = leftOutBy(run, objectApiName);
      return key.some((name) => {
        const field = name.toLowerCase();
        return rewritten.has(field) || leftOut.has(field);
      });
    });
    if (named) return true;
    const neutralized = new Set(runs.flatMap((run) => neutralizedBy(run, objectApiName, key)));
    if (neutralized.size === 0) return false;
    const contactPoints = contactPointsOf(await describe().catch(() => undefined));
    return [...neutralized].some((field) => contactPoints.has(field));
  }

  /**
   * Why an upsert of these rows is refused: earlier runs copied some of them
   * and wrote the fields it matches on with values of their own, or without
   * them, so that it would find none of those copies and write each a second
   * time. Undefined
   * when it finds them all, when a copy is gone, or when another record of the
   * target holds the row's key: written over, not doubled.
   *
   * @param rows - The rows as the write sends them.
   * @param sources - The rows as the source holds them, in the same order.
   * @param describe - The target's describe of the object, asked for when some
   *   of the rows have a copy.
   */
  async refusalOf(
    object: SyncObjectConfig,
    rows: readonly Row[],
    sources: readonly Row[],
    describe: Describe,
  ): Promise<string | undefined> {
    const lost = [...(await this.lostAmong(object, rows, sources, describe)).values()];
    return lost.length > 0 ? this.wordsOf(object.objectApiName, lost) : undefined;
  }

  /**
   * Of the rows of an upsert, by the first fifteen characters of their source
   * id, the copies an earlier run made that the key no longer finds: what
   * {@link refusalOf} refuses, and a Real-Time session leaves unwritten one by
   * one.
   *
   * A copy's anonymized field is told by a value that is not the row's. An
   * email or a phone number is told by what the copy holds too: nothing, or
   * an address or a number nobody can be reached at. Any other is not the
   * run's doing: it was kept, or changed in the target since. A field left out
   * is told by a copy that holds nothing there: filled since, it is somebody's.
   */
  async lostAmong(
    object: SyncObjectConfig,
    rows: readonly Row[],
    sources: readonly Row[],
    describe: Describe,
  ): Promise<ReadonlyMap<string, CopyRewritten>> {
    const lost = new Map<string, CopyRewritten>();
    const key = keyOf(object);
    if (!key) return lost;
    const { objectApiName } = object;
    const rowOf = new Map<string, Row>();
    for (const [at, { Id: id }] of sources.entries()) {
      if (typeof id === 'string') rowOf.set(idKey(id), rows[at] ?? {});
    }
    const runs = (await this.runs()).filter(({ copies = {} }) =>
      Object.keys(copies).some((source) => rowOf.has(idKey(source))),
    );
    if (runs.length === 0) return lost;
    const target = await describe().catch(() => undefined);
    const described = target && matchKeyFieldsOf(target, key);
    if (!described || 'cause' in described) return lost;
    const { fields } = described;
    const contactPoints = contactPointsOf(target);

    const copies = new Map<string, CopyRewritten>();
    for (const run of runs) {
      const anonymized = rewrittenBy(run, objectApiName);
      const leftOut = leftOutBy(run, objectApiName);
      const neutralized = new Set(neutralizedBy(run, objectApiName, key));
      const ofRun = fields.flatMap((field): RewrittenField[] => {
        const name = field.name.toLowerCase();
        // A lookup says nothing: the target's names its own record, the row's still the source's.
        if (field.kind === 'reference') return [];
        if (anonymized.has(name)) return [{ ...field, how: 'anonymized', run }];
        if (neutralized.has(name) && contactPoints.has(name))
          return [{ ...field, how: 'unreachable', run }];
        return leftOut.has(name) ? [{ ...field, how: 'leftOut', run }] : [];
      });
      for (const [source, copy] of Object.entries(run.copies ?? {})) {
        const of = idKey(source);
        if (rowOf.has(of))
          copies.set(of, { copy, fields: writtenLast(copies.get(of), copy, ofRun) });
      }
    }
    // A row whose key is empty now finds nothing and creates nothing: the
    // write holds it back itself (`MATCH_KEY_EMPTY`), and the others go.
    const asked = [...copies].filter(([source, copy]) => {
      const row = rowOf.get(source) ?? {};
      return (
        copy.fields.length > 0 &&
        fields.every(({ name, kind }) => keyPartOf(kind, valueOf(row, name)) !== null)
      );
    });

    const held = await this.held(
      objectApiName,
      fields,
      asked.map(([, { copy }]) => copy),
    );
    const heldById = new Map(held.map((row) => [idKey(String(row.Id)), row]));
    for (const [source, { copy, fields: rewritten }] of asked) {
      const there = heldById.get(idKey(copy));
      if (!there) continue;
      const row = rowOf.get(source) ?? {};
      const changed = rewritten.filter((field) => {
        if (sameIn(field, there, row)) return false;
        if (field.how === 'anonymized') return true;
        const value = valueOf(there, field.name);
        if (keyPartOf(field.kind, value) === null) return true;
        const kind = contactPoints.get(field.name.toLowerCase());
        return field.how === 'unreachable' && kind && holdsAnUnreachable(kind, value);
      });
      if (changed.length > 0) lost.set(source, { copy, fields: changed });
    }
    for (const source of await this.heldElsewhere(objectApiName, fields, lost, rowOf)) {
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

  private wordsOf(objectApiName: string, lost: readonly CopyRewritten[]): string {
    const { runs } = this.reads;
    const rewritten = lost.flatMap((copy) => copy.fields);
    const fields = new Set(rewritten.map(({ name }) => name));
    const hows = new Set(rewritten.map(({ how }) => how));
    const { copied, holds, does } = rewrittenWords(hows);
    const byRun = new Map(rewritten.map(({ run }) => [run.runId, run]));
    const files = [...byRun.keys()].map((runId) => runs.pathOf(runId));
    const waysOut = [...byRun.values()].map((run) =>
      runs.wayOut(runs.pathOf(run.runId), new Set(['unpaired']), endedOf(run)),
    );
    const one = lost.length === 1;
    return (
      `${lost.length} ${objectApiName} record${one ? '' : 's'} an earlier run ${copied} ` +
      `(${files.join(', ')}) ${one ? holds.one : holds.other} the source's value in ` +
      `${[...fields].join(', ')}: matched on it, ${one ? 'it' : 'each'} would be written a second ` +
      `time. Match ${objectApiName} on a field no run ${does}, such as an External ID; or ` +
      `${waysOut.join(', and ')}, then run again.`
    );
  }
}
