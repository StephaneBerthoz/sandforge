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
 * proved: every row the masking read put back, each field written, each value
 * read again. A doubt leaves it, as the person asked lifts one too many and
 * nothing takes back values given out: a run masks the records created once
 * its snapshot was read, which no restore of it holds, and a resume keeps no
 * snapshot of its own to know its rows by.
 *
 * Nor is it lifted for good. A backup kept while it held keeps what it wrote,
 * the snapshot of a later masking above all: written back, it brings that
 * masking back, for the fields it writes.
 */

import type { DataChangeLine, DataChangeMark } from './dataChangeMarks.js';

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
}

/** What a restore proved given back of a masking, and when. */
interface GivenBack {
  one: Standing;
  fields: string[];
  at: string;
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
  let standing: Standing[] = [];
  const givenBack: GivenBack[] = [];
  /** End what `run` began: the line that ends it stands for those of its way. When it began. */
  const ended = (run: string | undefined): string | undefined => {
    const began = standing.find((one) => one.begun && run !== undefined && one.of.run === run);
    standing = standing.filter((one) => !one.begun || run === undefined || one.of.run !== run);
    return began?.since;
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
      standing.push(...givenBack.flatMap((one) => broughtBack(one, line)));
    } else if (line.kind === 'restored') {
      standing = standing.flatMap((one) => {
        const fields = fieldsGivenBack(one, line);
        if (fields.length === 0 || one.mark.kind !== 'masked') {
          return [goesOnFrom(one, line.run) ? endedAt(one, line.at) : one];
        }
        givenBack.push({ one, fields, at: line.at });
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
      });
    }
  }
  return standing.map(({ mark }) => mark);
}

/** `one`, ended at `at` when it was begun and not ended. */
function endedAt(one: Standing, at: string): Standing {
  if (!one.begun || one.mark.kind !== 'masked') return one;
  return { ...one, begun: false, mark: { kind: 'masked', at, fields: one.mark.fields } };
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
 * of the run whose snapshot it wrote, of each object whose rows are the ones
 * the run read.
 */
function fieldsGivenBack(
  one: Standing,
  line: Extract<DataChangeLine, { kind: 'restored' }>,
): string[] {
  if (one.mark.kind !== 'masked') return [];
  const ofSet = line.set !== undefined && one.of.set === line.set;
  // A resume names the run it carries on as its set, and is a run of its own.
  const ofRun = line.run !== undefined && one.of.run === line.run;
  if (!ofSet && !ofRun) return [];
  const put = lowered(line.fields);
  return one.mark.fields.filter((field) => {
    const object = objectOf(field);
    const read = one.rows?.[object];
    return (
      put.has(field.toLowerCase()) &&
      (ofSet || (read !== undefined && read === line.rows?.[object]))
    );
  });
}

/** The masking values written back bring back, when they were read while it held: its fields among them. */
function broughtBack(
  { one, fields, at }: GivenBack,
  line: Extract<DataChangeLine, { kind: 'restoring' }>,
): Standing[] {
  if (line.set !== undefined && one.of.set === line.set) return [];
  const heldThen =
    Date.parse(one.since) < Date.parse(line.to ?? line.from) &&
    Date.parse(at) > Date.parse(line.from);
  if (!heldThen) return [];
  const names = lowered(line.fields ?? []);
  const objects = lowered(line.objects ?? []);
  const back = fields.filter(
    (field) => names.has(field.toLowerCase()) || objects.has(objectOf(field).toLowerCase()),
  );
  if (back.length === 0) return [];
  return [
    {
      ...one,
      mark: { kind: 'masked', at: line.at, fields: back },
      begun: false,
      since: line.at,
    },
  ];
}

function lowered(names: readonly string[]): Set<string> {
  return new Set(names.map((name) => name.toLowerCase()));
}

function objectOf(field: string): string {
  return field.slice(0, field.indexOf('.'));
}
