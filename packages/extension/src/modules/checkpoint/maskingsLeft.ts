/**
 * Of the lines DataOps keeps of an org (`dataChangeMarks.ts`), the maskings
 * that still hold: those it began and never ended, and those it ended, less
 * what was proven given back. An erasure holds from then on: one killed on
 * its way is known by the line it wrote before its first write.
 *
 * A masking writes a line before its first write of an object, and one as it
 * ends. Killed between the two, it had left no word of what it wrote over: an
 * undo and a replay had nothing to be refused by. Ended, its last line stands
 * for the ones before, and names only the objects whose records it wrote.
 * Killed, it has no end until what it left is masked: by a resume of it that
 * went through, or by a run of its own over every record; or until its own
 * snapshot is put back whole, after which nothing goes on from it.
 *
 * A masking is lifted by its own restore alone, and only of what that restore
 * proved: every row the masking wrote over put back, each field written, each
 * value read again. A run that masks only the records its snapshot holds says
 * so (`copied`), and so does a resume of it, held to the same snapshot: one
 * restore of that snapshot gives back what they all wrote. The rows of a run
 * that does not say it are told by their digest, and nothing by a resume: a
 * doubt leaves the masking, as the person asked lifts one too many and nothing
 * takes back values given out.
 *
 * Nor is it lifted for good. A backup kept while it held keeps what it wrote,
 * the snapshot of a later masking above all: written back, it brings that
 * masking back, for the fields it writes. So does a slice of its own set read
 * once another was masked, a person account's fields being its contact's. A
 * masking brought back keeps when it had held: what was read of the org
 * meanwhile holds the masked values, and gives none back from before it
 * ({@link endedAfterRead}). One a rewind brought back goes with the undo of
 * that rewind, once the undo says it took back all of it, unless something
 * else wrote it back too since.
 */

import type { DataChangeLine, DataChangeMark } from './dataChangeMarks.js';
import { onTheAccount } from './personMaskings.js';

/** What a line says a run is known by, and the set of slices, or the run, it goes on. */
interface OfRun {
  run?: string;
  set?: string;
}

/** A change an org holds, with what its lines say of it. */
interface Standing {
  mark: DataChangeMark;
  /** Of one begun, and not ended. */
  begun: boolean;
  /** When it began, as far as its lines say. */
  since: string;
  of: OfRun;
  /** Per object it read to its end, the rows it read. */
  rows?: Readonly<Record<string, string>>;
  /** Whether it masked only records its snapshot, or that of the run it goes on, holds. */
  copied?: true;
  /** When values kept earlier first went back over its fields: it holds whole no more from there. */
  partBack?: string;
  /** Of a masking brought back, the times it held before. */
  before?: readonly Held[];
}

/**
 * A time a masking held: begun at `since`, it held whole from `from` until
 * `to`, when what gave it back began to write, and no more at `until`.
 */
interface Held {
  since: string;
  from: string;
  to: string;
  until: string;
}

/** What a restore proved given back of a masking, and every time it held. */
interface GivenBack {
  one: Standing;
  fields: string[];
  held: readonly Held[];
}

/** What was read of an org: from when, until when, and, of what a rewind wrote over, its id. */
export interface ReadOfOrg {
  from: string;
  to?: string;
  rewindId?: string;
}

/**
 * Whether `mark` ended after `read` began, which may then hold what the
 * masking or the erasure took away. A masking brought back counts neither for
 * what was read whole while it had held, nor for what the rewind that brought
 * it back wrote over: its undo gives back what that rewind had taken away.
 * What was read at a moment no one can say counts.
 */
export function endedAfterRead(mark: DataChangeMark, read: ReadOfOrg): boolean {
  const from = Date.parse(read.from);
  if (Date.parse(mark.at) <= from) return false;
  if (mark.kind === 'erased') return true;
  if (mark.broughtBackBy !== undefined && mark.broughtBackBy === read.rewindId) return false;
  const to = Date.parse(read.to ?? read.from);
  return !(mark.heldBefore ?? []).some(
    (held) => Date.parse(held.from) <= from && to <= Date.parse(held.to),
  );
}

/**
 * `mark` as a rewind reads it: a masking killed on its way ended, for all it
 * knows, no sooner than `now`. A record deleted since it began may be one it
 * never reached, in the recycle bin with the values it had.
 */
export function endedByNow(mark: DataChangeMark, now: Date = new Date()): DataChangeMark {
  return mark.kind === 'masked' && mark.unfinished ? { ...mark, at: now.toISOString() } : mark;
}

/**
 * The changes `lines` say an org still holds, in their order: a masking begun
 * and not ended dated from when it began, and said to have no end, and none a
 * later line says nothing is left of.
 */
export function changesStanding(lines: readonly DataChangeLine[]): DataChangeMark[] {
  return standingOf(lines).map(({ mark }) => mark);
}

/**
 * The fields `lines` say an org still holds masked by the run or the set `of`,
 * those that went on with it included: none once it is lifted, undefined when
 * they hold no masking of it.
 */
export function fieldsLeftOf(lines: readonly DataChangeLine[], of: string): string[] | undefined {
  const kept = lines.some(
    (line) =>
      (line.kind === 'masking' || line.kind === 'masked') && (line.run === of || line.set === of),
  );
  if (!kept) return undefined;
  const left = standingOf(lines).flatMap((one) =>
    one.mark.kind === 'masked' && goesOnFrom(one, of) ? one.mark.fields : [],
  );
  return [...new Set(left)];
}

function standingOf(lines: readonly DataChangeLine[]): Standing[] {
  let standing: Standing[] = [];
  let givenBack: GivenBack[] = [];
  /** Of each rewind undone, when its first undo began to write. */
  const undoing = new Map<string, string>();
  /** End what `run` began: the line that ends it stands for those of its way. When it began. */
  const ended = (run: string | undefined): string | undefined => {
    const began = standing.find((one) => one.begun && run !== undefined && one.of.run === run);
    standing = standing.filter((one) => !one.begun || run === undefined || one.of.run !== run);
    return began?.since;
  };
  /** The rewind `undoes` is being undone, or was, at `at`: what it brought back may be given back. */
  const undone = (undoes: string | undefined, at: string): void => {
    if (undoes === undefined) return;
    const began = undoing.get(undoes) ?? at;
    undoing.set(undoes, began);
    const back = standing.filter(({ mark }) => broughtBackBy(mark, undoes));
    // One line of it says more than the one before, of an undo gone on with.
    givenBack = givenBack
      .filter(({ one }) => !back.includes(one))
      .concat(back.map((one) => givenBackOf(one, at, began)));
  };
  for (const line of lines) {
    if (line.kind === 'erased' || line.kind === 'erasing') {
      if (line.kind === 'erased') ended(line.run);
      standing.push({
        mark: { kind: 'erased', at: line.at, objects: line.objects },
        begun: line.kind === 'erasing',
        since: line.at,
        of: line.run !== undefined ? { run: line.run } : {},
      });
    } else if (line.kind === 'unmasked') {
      ended(line.run);
    } else if (line.kind === 'finished') {
      standing = standing.map((one) => (goesOnFrom(one, line.of) ? endedAt(one, line.at) : one));
    } else if (line.kind === 'restoring') {
      const back = givenBack.map((one) => ({ one, fields: fieldsBroughtBack(one, line) }));
      standing.push(
        ...back.flatMap(({ one, fields }) =>
          fields.length > 0 ? [broughtBack(one, fields, line)] : [],
        ),
      );
      // It holds from here: what is written back after says no more of it. But
      // the undo of the rewind that brought it back may take it away.
      givenBack = back.flatMap(({ one, fields }) => {
        const left = one.fields.filter((field) => !fields.includes(field));
        return left.length > 0 ? [{ ...one, fields: left }] : [];
      });
      standing = standing.map((one) => partBackAt(one, line));
      undone(line.undoes, line.at);
      for (const one of [...standing]) standing.push(...broughtBackToo(one, line, standing));
    } else if (line.kind === 'undone') {
      // Read while the undo wrote, a record may hold the masked values still.
      undone(line.undoes, line.at);
      standing = standing.filter(({ mark }) => !broughtBackBy(mark, line.undoes));
    } else if (line.kind === 'restored') {
      standing = standing.flatMap((one) => {
        const fields = fieldsGivenBack(one, line);
        if (fields.length === 0 || one.mark.kind !== 'masked') {
          return [goesOnFrom(one, line.run) ? endedAt(one, line.at) : one];
        }
        givenBack.push({ ...givenBackOf(one, line.at, line.began), fields });
        const left = one.mark.fields.filter((field) => !fields.includes(field));
        return left.length > 0 ? [{ ...one, mark: { ...one.mark, fields: left } }] : [];
      });
    } else {
      const began = line.kind === 'masked' ? ended(line.run) : undefined;
      if (line.kind === 'masked') {
        standing = standing.map((one) => (masksAllOf(line, one) ? endedAt(one, line.at) : one));
      }
      standing.push({
        mark: {
          kind: 'masked',
          at: line.at,
          ...(line.kind === 'masking' ? { began: line.at } : began !== undefined ? { began } : {}),
          fields: line.fields,
          ...(line.kind === 'masking' ? { unfinished: true as const } : {}),
        },
        begun: line.kind === 'masking',
        since: began ?? line.at,
        of: {
          ...(line.run !== undefined ? { run: line.run } : {}),
          ...(line.set !== undefined ? { set: line.set } : {}),
        },
        ...(line.kind === 'masked' && line.rows ? { rows: line.rows } : {}),
        ...(line.copied ? { copied: line.copied } : {}),
      });
    }
  }
  return standing;
}

/** `one`, ended at `at` when it was begun and not ended. */
function endedAt(one: Standing, at: string): Standing {
  if (!one.begun || one.mark.kind !== 'masked') return one;
  const { began, fields } = one.mark;
  const mark = { kind: 'masked' as const, at, ...(began !== undefined ? { began } : {}), fields };
  return { ...one, begun: false, mark };
}

/** Whether `one` is of the run or the set `id`, or of a resume of it. */
function goesOnFrom({ of }: Standing, id: string | undefined): boolean {
  return id !== undefined && (of.run === id || of.set === id);
}

/** Whether a run masked every record of what `one` was masking, each field of it. */
function masksAllOf(
  { fields, whole = [] }: Extract<DataChangeLine, { kind: 'masked' }>,
  one: Standing,
): boolean {
  if (whole.length === 0 || one.mark.kind !== 'masked') return false;
  const masked = lowered(fields);
  return one.mark.fields.every(
    (field) => masked.has(field.toLowerCase()) && whole.includes(objectOf(field)),
  );
}

/**
 * Of a masking, the fields a restore proved given back: those of its set, once
 * every slice of it was put back, the rows masked being the slices' own; those
 * of the run whose snapshot it wrote, and of the runs that went on with it,
 * when they masked only what that snapshot holds, or of each object whose rows
 * are the ones the run read.
 */
function fieldsGivenBack(
  one: Standing,
  line: Extract<DataChangeLine, { kind: 'restored' }>,
): string[] {
  if (one.mark.kind !== 'masked') return [];
  const ofSet = line.set !== undefined && one.of.set === line.set;
  // A resume names the run it carries on as its set, and is a run of its own.
  const ofRun =
    line.run !== undefined &&
    (one.of.run === line.run || (one.copied === true && one.of.set === line.run));
  if (!ofSet && !ofRun) return [];
  const put = lowered(line.fields);
  return one.mark.fields.filter((field) => {
    const object = objectOf(field);
    const read = one.rows?.[object];
    return (
      put.has(field.toLowerCase()) &&
      (ofSet || one.copied === true || (read !== undefined && read === line.rows?.[object]))
    );
  });
}

/** `one` given back at `at` by what began to write at `began`, all its fields. */
function givenBackOf(one: Standing, at: string, began: string = at): GivenBack {
  const { partBack = began } = one;
  return {
    one,
    fields: one.mark.kind === 'masked' ? one.mark.fields : [],
    held: [
      ...(one.before ?? []),
      // Killed on its way, it never held whole.
      {
        since: one.since,
        from: one.begun ? at : one.mark.at,
        to: earlier(partBack, began),
        until: at,
      },
    ],
  };
}

/** Whether the rewind `rewindId` brought the masking of `mark` back. */
function broughtBackBy(mark: DataChangeMark, rewindId: string | undefined): boolean {
  return rewindId !== undefined && mark.kind === 'masked' && mark.broughtBackBy === rewindId;
}

/**
 * Of a masking given back, the fields that values read while it held bring
 * back, once written. Those an undo writes were read before its rewind wrote
 * over them, so before the time that rewind had it hold.
 */
function fieldsBroughtBack(
  { one: { mark }, fields, held }: GivenBack,
  line: Extract<DataChangeLine, { kind: 'restoring' }>,
): string[] {
  const from = Date.parse(line.from);
  const to = Date.parse(line.to ?? line.from);
  const times = broughtBackBy(mark, line.undoes) ? held.slice(0, -1) : held;
  if (!times.some((one) => Date.parse(one.since) < to && Date.parse(one.until) > from)) return [];
  return writtenBack(fields, line);
}

/** Of `fields`, those `line` writes back, a person account's under either of its names. */
function writtenBack(
  fields: readonly string[],
  line: Extract<DataChangeLine, { kind: 'restoring' }>,
): string[] {
  const names = lowered((line.fields ?? []).flatMap((field) => [field, onTheAccount(field)]));
  const objects = lowered(line.objects ?? []);
  return fields.filter(
    (field) =>
      names.has(field.toLowerCase()) ||
      names.has(onTheAccount(field).toLowerCase()) ||
      objects.has(objectOf(field).toLowerCase()),
  );
}

/**
 * `one` once `line` writes back values over its fields: a set put back a few
 * slices at a time holds a part of its masking from the first of them on, and
 * what is read of the org in between holds both.
 */
function partBackAt(one: Standing, line: Extract<DataChangeLine, { kind: 'restoring' }>): Standing {
  const { mark, partBack } = one;
  // Brought back by this very line, it holds from it.
  if (mark.kind !== 'masked' || partBack !== undefined || mark.at === line.at) return one;
  return writtenBack(mark.fields, line).length > 0 ? { ...one, partBack: line.at } : one;
}

function earlier(one: string, other: string): string {
  return Date.parse(one) < Date.parse(other) ? one : other;
}

/** The masking of `fields` once `line` brought it back. */
function broughtBack(
  { one, held }: GivenBack,
  fields: string[],
  line: Extract<DataChangeLine, { kind: 'restoring' }>,
): Standing {
  const heldBefore = held.flatMap(({ from, to }) =>
    Date.parse(from) < Date.parse(to) ? [{ from, to }] : [],
  );
  return {
    ...one,
    partBack: undefined,
    mark: {
      kind: 'masked',
      at: line.at,
      began: line.at,
      fields,
      ...(heldBefore.length > 0 ? { heldBefore } : {}),
      ...(line.rewind !== undefined ? { broughtBackBy: line.rewind } : {}),
    },
    begun: false,
    since: line.at,
    before: held,
  };
}

/**
 * Of a masking a rewind brought back, what `line` brings back too, of values
 * read while it held, before that rewind or since: kept beside, as the undo of
 * that rewind takes back none of it, and in the records the rewind never wrote
 * the values are masked still. Counted once, unless a rewind wrote it, whose
 * own undo may take it back. The undo of another rewind puts back no more than
 * the org held before that one.
 */
function broughtBackToo(
  one: Standing,
  line: Extract<DataChangeLine, { kind: 'restoring' }>,
  standing: readonly Standing[],
): Standing[] {
  const by = one.mark.kind === 'masked' ? one.mark.broughtBackBy : undefined;
  if (by === undefined || by === line.rewind || line.undoes !== undefined) return [];
  const held = givenBackOf(one, line.at);
  // The marks of one masking share the run they name.
  const counted = standing.flatMap(({ of, mark }) =>
    of === one.of &&
    mark.kind === 'masked' &&
    (mark.broughtBackBy === undefined || mark.broughtBackBy === line.rewind)
      ? mark.fields
      : [],
  );
  const fields = fieldsBroughtBack(held, line).filter((field) => !counted.includes(field));
  return fields.length > 0 ? [broughtBack(held, fields, line)] : [];
}

function lowered(names: readonly string[]): Set<string> {
  return new Set(names.map((name) => name.toLowerCase()));
}

function objectOf(field: string): string {
  return field.slice(0, field.indexOf('.'));
}
