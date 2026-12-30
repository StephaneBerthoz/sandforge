/**
 * What DataOps changed in an org that a rewind must not take back unasked:
 * the fields a masking run wrote over, and the objects a subject erasure
 * wrote to, each with when it ended. Kept on this machine beside the org's
 * checkpoints, read by every preview and rewind of one.
 *
 * A checkpoint taken before a masking holds the real values, and a rewind
 * gives back every field changed since: run for the panel's own advice — a
 * checkpoint before a risky run, beside the masking's backups — it unmasked
 * the org without a word, and the real values went back into field history
 * too. A checkpoint taken before an erasure still holds the person, whom a
 * rewind brings back from the recycle bin or makes again. An environment's
 * rewind already refused both (`MASKED`); the Checkpoint module's did not.
 *
 * Every masking and every erasure goes through the DataOps handlers, which
 * the panel, `sandforge dataops` and an environment's mask resource share:
 * each run that wrote ends by appending one line here, in the folder of the
 * org in the checkpoint store the panel and the command line share. A line
 * holds a date and names — `Object.Field` of a masking, the objects of an
 * erasure — never a value nor a record's Id: the request log of an erasure
 * keeps none either, and what a rewind needs is when and which field. A
 * masking names its run beside them, and its set when it goes in slices: it
 * keeps a line before it writes an object too, for one killed on its way.
 * What puts back values kept before — a restore, a rewind and its undo, the
 * removal of a Sync run — keeps one before it writes, for the maskings those
 * values may bring back; a restore, another once it proved it put back all a
 * masking wrote over, that nothing of it is left, and an undo, once it proved
 * it took back all its rewind did (`maskingsLeft.ts`).
 *
 * ```
 * <store>/<organizationId>/data-changes.ndjson
 * ```
 *
 * A preview and a rewind read the file of the store they use and that of the
 * default store, where the handlers write: a checkpoint kept in a folder
 * `--store` names is guarded the same. A line counts against a checkpoint
 * when its run ended after the take began (`readFrom`): a run that ended
 * while the take read may have changed rows the take read before, and the
 * checkpoint holds those as they were. The run's end is this machine's
 * clock, the take's the org's: a run that ended within the seconds the two
 * clocks differ by of the take's beginning may fall on either side of it.
 *
 * Lines are appended, never rewritten: two runs ending at once each add
 * theirs whole. A line that does not parse — one the machine went down on,
 * a file another tool wrote — is left out of the reading, and the log says
 * how many were. A masking or an erasure run from another machine is not
 * known here, as that machine's checkpoints are not.
 */

import { existsSync } from 'node:fs';
import { appendFile, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import * as z from 'zod';
import {
  checkpointFieldKeySchema,
  type CheckpointRefusal,
  type OrgCheckpoint,
  type RewindErasedSince,
  type RewindMaskedSince,
} from '@sandforge/shared';
import { ACCOUNT, CONTACT } from '../../core/common/platformRecords.js';
import { sayKept } from '../../core/storage/unreadKept.js';
import {
  comparedFields,
  spokenForFields,
  standInFields,
  withThoseSpokenFor,
} from './checkpointFields.js';
import { ROWS_DIGEST } from '../dataops/rowsDigest.js';
import {
  changesStanding,
  endedAfterRead,
  endedByNow,
  fieldsLeftOf,
  type ReadOfOrg,
} from './maskingsLeft.js';
import {
  CHECKPOINT_FILE_MODE,
  defaultCheckpointStoreRoot,
  makePrivateDir,
  organizationKey,
  type CheckpointFolder,
} from './OrgCheckpointStore.js';
import { hasPersonAccounts, maskedOnTheAccount } from './personMaskings.js';
import { setAsideNames } from './setAsideNames.js';

/** The file of an org's folder in the store its changes are kept in. */
export const DATA_CHANGES_FILE = 'data-changes.ndjson';

/** An object's API name, as an erasure's line names it. */
const objectNameSchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_]*$/)
  .max(80);

const atSchema = z.iso.datetime({ offset: true });

/** The id SandForge gave a run, or a set of slices: never the org's. */
const runIdSchema = z.string().min(1).max(240);

const fieldsSchema = z.array(checkpointFieldKeySchema).min(1).max(10_000);

/** Per object, which rows a run read or a restore put back: a digest of them, no Id. */
const rowsSchema = z.record(objectNameSchema, z.string().regex(ROWS_DIGEST));

const maskedLine = {
  at: atSchema,
  fields: fieldsSchema,
  /** The masking run; absent from a line an earlier version wrote. */
  run: runIdSchema.optional(),
  /** The set its slices are of, or the run a resume carries on. */
  set: runIdSchema.optional(),
  /** Set by one that masks only records its snapshot, or that of the run it carries on, holds. */
  copied: z.literal(true).optional(),
};

const erasedLine = { at: atSchema, objects: z.array(objectNameSchema).min(1).max(1_000) };

const lineSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('masked'),
    ...maskedLine,
    /** Of each object a run read to its end, the rows it read. */
    rows: rowsSchema.optional(),
    /** The objects every record of which it read, held to no filter. */
    whole: z.array(objectNameSchema).max(1_000).optional(),
  }),
  // Before a masking's first write of an object. An earlier version leaves
  // the line out, as any it does not know.
  z.object({ kind: z.literal('masking'), ...maskedLine }),
  // The org refused every record the run `run` sent: it changed none.
  z.object({ kind: z.literal('unmasked'), at: atSchema, run: runIdSchema }),
  // The run or the set `of`, which was stopped or killed, is masked to its
  // end by the one that went on with it.
  z.object({ kind: z.literal('finished'), at: atSchema, of: runIdSchema }),
  // Before values kept earlier are written back, whatever comes of it.
  z.object({
    kind: z.literal('restoring'),
    at: atSchema,
    /** When those values were read, on this machine: at `from`, or on until `to`. */
    from: atSchema,
    to: atSchema.optional(),
    /** What is written back: fields, or whole objects. */
    fields: fieldsSchema.optional(),
    objects: z.array(objectNameSchema).min(1).max(1_000).optional(),
    /** The rewind that writes them. */
    rewind: runIdSchema.optional(),
    /** The rewind they undo. */
    undoes: runIdSchema.optional(),
  }),
  // The rewind `undoes` is taken back whole, each value read again.
  z.object({ kind: z.literal('undone'), at: atSchema, undoes: runIdSchema }),
  // The values the snapshot of the run `run`, or every slice of the set
  // `set`, kept of `fields` are back in the org, each read again.
  z.object({
    kind: z.literal('restored'),
    at: atSchema,
    fields: fieldsSchema,
    run: runIdSchema.optional(),
    set: runIdSchema.optional(),
    /** The rows put back, by object. */
    rows: rowsSchema.optional(),
    /** When it began to write, the masking holding whole until then; absent when it wrote nothing. */
    began: atSchema.optional(),
  }),
  z.object({ kind: z.literal('erased'), ...erasedLine, run: runIdSchema.optional() }),
  // Before an erasure's first write.
  z.object({ kind: z.literal('erasing'), ...erasedLine, run: runIdSchema }),
]);

/** One line of the file. */
export type DataChangeLine = z.infer<typeof lineSchema>;

/**
 * What an org still holds of one run: when it ended and what it changed, names
 * alone. A masking killed on its way is `unfinished`, and its date is when it
 * began the object: a record deleted after it may never have been masked. One
 * given back, then brought back by values kept while it held, is dated from
 * when they were written, and says when it had held whole and, when a rewind
 * wrote them, which (`endedAfterRead`).
 */
export type DataChangeMark =
  | {
      kind: 'masked';
      at: string;
      /** When it began to write, as its lines say; absent when none does. */
      began?: string;
      fields: string[];
      unfinished?: true;
      heldBefore?: Array<{ from: string; to: string }>;
      broughtBackBy?: string;
    }
  | { kind: 'erased'; at: string; objects: string[] };

/** What a run changed, as its handler hands it in: the date is the store's to add. */
export type DataChange =
  | {
      kind: 'masked' | 'masking';
      fields: readonly string[];
      run?: string;
      set?: string;
      rows?: Readonly<Record<string, string>>;
      whole?: readonly string[];
      copied?: true;
    }
  | { kind: 'unmasked'; run: string }
  | { kind: 'finished'; of: string }
  | {
      kind: 'restoring';
      from: string;
      to?: string;
      fields?: readonly string[];
      objects?: readonly string[];
      rewind?: string;
      undoes?: string;
    }
  | { kind: 'undone'; undoes: string }
  | {
      kind: 'restored';
      fields: readonly string[];
      run?: string;
      set?: string;
      rows?: Readonly<Record<string, string>>;
      began?: string;
    }
  | { kind: 'erased'; objects: readonly string[]; run?: string }
  | { kind: 'erasing'; objects: readonly string[]; run: string };

/** The lines that add a change; the others say something of one kept before them. */
const ADDS: ReadonlySet<DataChange['kind']> = new Set(['masked', 'masking', 'erased', 'erasing']);

/** Where an org's changes are kept in the store at `root`. */
export function dataChangesFileOf(root: string, organizationId: string): string {
  return join(root, organizationKey(organizationId), DATA_CHANGES_FILE);
}

/**
 * Keep what a masking or an erasure run changed in `organizationId`, ended
 * now: a line appended to the org's file of the default store, its folder
 * and file its owner's alone. Names that are not `Object.Field`, or not an
 * object's, are left out, and a change that names none keeps nothing. Nor
 * does what puts values back in an org nothing is kept of: no masking is
 * there for it to undo, or to bring back.
 *
 * @throws When the Organization Id is not one, or the file cannot be
 *   written: the caller says the rewind will not know of the run.
 */
export async function markDataChange(
  organizationId: string,
  change: DataChange,
  options: { root?: string; now?: Date } = {},
): Promise<void> {
  const at = (options.now ?? new Date()).toISOString();
  const line = lineSchema.safeParse({ ...namesOf(change), at });
  if (!line.success) return;
  const file = dataChangesFileOf(options.root ?? defaultCheckpointStoreRoot(), organizationId);
  if (!ADDS.has(change.kind) && !existsSync(file)) return;
  await makePrivateDir(dirname(file));
  await appendFile(file, `${JSON.stringify(line.data)}\n`, {
    encoding: 'utf8',
    mode: CHECKPOINT_FILE_MODE,
  });
}

/** `change` with the names a line can hold alone, each once. */
function namesOf(change: DataChange): DataChange {
  const named = { ...change } as { fields?: readonly string[]; objects?: readonly string[] };
  if (named.fields !== undefined) {
    named.fields = unique(
      named.fields.filter((f) => checkpointFieldKeySchema.safeParse(f).success),
    );
  }
  if (named.objects !== undefined) {
    named.objects = unique(named.objects.filter((o) => objectNameSchema.safeParse(o).success));
  }
  return named as DataChange;
}

/** Each name once, as first given. */
function unique(names: readonly string[]): string[] {
  return [...new Set(names)];
}

/** An org's folder in the store a checkpoint of it is kept in. */
type OrgFolder = Pick<CheckpointFolder, 'dir' | 'organizationId'>;

/** Where a line of what a checkpoint's org is given back is kept, and its date. */
interface KeptWhere {
  now?: Date;
  defaultRoot?: string;
}

/**
 * Keep, before the rewind `rewindId` to `checkpoint` writes, that it gives
 * back what the org held as the checkpoint was read: a masking that held then
 * and was given back since holds again (`maskingsLeft.ts`). In each store
 * changes are read from that knows of one, for the objects it is `limitedTo`,
 * or them all.
 *
 * @throws When it cannot be written: the rewind has written nothing yet.
 */
export async function markRewindBegun(
  folder: OrgFolder,
  rewindId: string,
  checkpoint: Pick<OrgCheckpoint, 'readFrom' | 'takenAt' | 'objects'>,
  { limitedTo, ...where }: KeptWhere & { limitedTo?: ReadonlySet<string> } = {},
): Promise<void> {
  const names = checkpoint.objects.map((object) => object.objectApiName);
  await markWrittenBack(
    folder,
    {
      kind: 'restoring',
      from: checkpoint.readFrom,
      to: checkpoint.takenAt,
      objects: writtenTogether(
        names.filter((name) => limitedTo?.has(name) !== false),
        checkpoint.objects,
      ),
      rewind: rewindId,
    },
    where,
  );
}

/**
 * Keep, before the undo of the rewind `undoes` writes, that it gives back what
 * the org held as that rewind ran, `from` its beginning `to` its end, of
 * `objects`: as {@link markRewindBegun} does of a checkpoint's. `held` are the
 * checkpoint's objects.
 *
 * @throws When it cannot be written: the undo has written nothing yet.
 */
export async function markUndoBegun(
  folder: OrgFolder,
  { undoes, from, to, objects }: { undoes: string; from: string; to: string; objects: string[] },
  held: OrgCheckpoint['objects'],
  where: KeptWhere = {},
): Promise<void> {
  const change = { from, to, objects: writtenTogether(objects, held), undoes };
  await markWrittenBack(folder, { kind: 'restoring', ...change }, where);
}

/**
 * Keep that the rewind `undoes` is taken back whole, each value its undo gave
 * back read again: the maskings it had brought back hold no more. Never kept
 * of an undo that left something, which may be a masked value.
 *
 * @throws When it cannot be written: those maskings are still counted.
 */
export async function markUndoEnded(
  folder: OrgFolder,
  undoes: string,
  where: KeptWhere = {},
): Promise<void> {
  await markWrittenBack(folder, { kind: 'undone', undoes }, where);
}

/** Keep `change` in each store the changes of the org of `folder` are read from. */
async function markWrittenBack(
  folder: OrgFolder,
  change: DataChange,
  { now, defaultRoot = defaultCheckpointStoreRoot() }: KeptWhere,
): Promise<void> {
  for (const root of unique([dirname(dirname(folder.dir)), defaultRoot].map((dir) => resolve(dir))))
    await markDataChange(folder.organizationId, change, { root, ...(now ? { now } : {}) });
}

/**
 * The objects written with `names`: with a person account its contact, and
 * with a contact its account, in an org whose checkpoint `held` tells it has
 * some.
 */
function writtenTogether(names: string[], held: OrgCheckpoint['objects']): string[] {
  return hasPersonAccounts(held) ? withPersonPair(names) : names;
}

/** `names`, with accounts beside contacts and contacts beside accounts: a person is one of each. */
export function withPersonPair(names: readonly string[]): string[] {
  const pair = [ACCOUNT, CONTACT];
  return names.some((name) => pair.includes(name)) ? unique([...names, ...pair]) : [...names];
}

/**
 * The changes kept for the org of a checkpoint's folder: those of the store
 * it is kept in, and those of the default store when it is kept in another.
 * A file that is not there holds none.
 */
export async function dataChangesOf(
  folder: OrgFolder,
  defaultRoot: string = defaultCheckpointStoreRoot(),
): Promise<DataChangeMark[]> {
  return (await linesOf(folder, defaultRoot)).flatMap((lines) => changesStanding(lines));
}

/**
 * The changes kept for the org of `folder` alone, those of the sandboxes it
 * became, once refreshed and at each refresh since, `became`, left out. A
 * sandbox whose registry entry still holds the Organization Id it had has
 * each line written under both, one after the other: what was done once it
 * was refreshed says nothing of the org a checkpoint of before was read from.
 */
export async function dataChangesBeforeRefresh(
  folder: OrgFolder,
  became: readonly OrgFolder[],
  defaultRoot: string = defaultCheckpointStoreRoot(),
): Promise<DataChangeMark[]> {
  const since: DataChangeLine[] = [];
  for (const org of became) {
    for (const lines of await linesOf(org, defaultRoot)) for (const line of lines) since.push(line);
  }
  return (await linesOf(folder, defaultRoot)).flatMap((lines) =>
    changesStanding(lines.filter((line) => !since.some((other) => keptTogether(line, other)))),
  );
}

/** Two lines of one change, written under the two Organization Ids of an org, are this near at most. */
const KEPT_TOGETHER_MS = 60_000;

/** Whether two orgs' lines are of one change: all they say but their dates, and those near. */
function keptTogether(a: DataChangeLine, b: DataChangeLine): boolean {
  return (
    Math.abs(Date.parse(a.at) - Date.parse(b.at)) < KEPT_TOGETHER_MS &&
    JSON.stringify({ ...a, at: '' }) === JSON.stringify({ ...b, at: '' })
  );
}

/**
 * Every object a masking of the org of `folder` wrote to, whether it still
 * holds or was given back since: what values kept as it held may bring back.
 */
export async function maskedObjectsOf(
  folder: OrgFolder,
  defaultRoot: string = defaultCheckpointStoreRoot(),
): Promise<string[]> {
  const fields = (await linesOf(folder, defaultRoot))
    .flat()
    .flatMap((line) => (line.kind === 'masked' || line.kind === 'masking' ? line.fields : []));
  return unique(fields.map((field) => field.slice(0, field.indexOf('.')))).sort();
}

/** The lines kept for the org of `folder`, file by file. */
async function linesOf(folder: OrgFolder, defaultRoot: string): Promise<DataChangeLine[][]> {
  const files = unique([
    resolve(dirname(folder.dir), DATA_CHANGES_FILE),
    resolve(defaultRoot, folder.organizationId, DATA_CHANGES_FILE),
  ]);
  const lines: DataChangeLine[][] = [];
  for (const file of files) lines.push(await linesIn(file));
  return lines;
}

/**
 * The changes kept for `organizationId` in the store at `root`, the default
 * store unless said: what a restore of DataOps reads, which keeps no
 * checkpoint folder. A file that is not there holds none.
 */
export async function dataChangesOfOrg(
  organizationId: string,
  root: string = defaultCheckpointStoreRoot(),
): Promise<DataChangeMark[]> {
  return changesStanding(await linesIn(dataChangesFileOf(root, organizationId)));
}

/**
 * The fields the run or the set `of` still counts as masked in
 * `organizationId`, none once it is lifted; undefined when nothing is kept of it.
 */
export async function maskedLeftOf(
  organizationId: string,
  of: string,
  root: string = defaultCheckpointStoreRoot(),
): Promise<string[] | undefined> {
  return fieldsLeftOf(await linesIn(dataChangesFileOf(root, organizationId)), of);
}

async function linesIn(file: string): Promise<DataChangeLine[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const lines: DataChangeLine[] = [];
  let unread = 0;
  for (const row of text.split('\n').flatMap((written) => written.split(LINE_BEGINS))) {
    if (row.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row);
    } catch {
      unread += 1;
      continue;
    }
    const line = lineSchema.safeParse(parsed);
    if (line.success) lines.push(line.data);
    else unread += 1;
  }
  if (unread > 0) {
    sayKept(
      `${unread} ${unread === 1 ? 'line' : 'lines'} of ${file} could not be read: a masking or ` +
        `an erasure kept there may not be counted against the checkpoints of its org`,
    );
  }
  return lines;
}

/**
 * Where a line begins, `kind` first in all of them: one cut short as it was
 * written has no new line, and the next is on the same row.
 */
const LINE_BEGINS = /(?=\{"kind":)/;

/** What DataOps changed since a checkpoint, as its preview and its rewind say it. */
export interface ChangedSince {
  maskedSince?: RewindMaskedSince;
  erasedSince?: RewindErasedSince;
}

/**
 * What of `marks` ended after `checkpoint` began to be read: the fields it
 * compares that a masking wrote over, as the checkpoint names them — those of
 * a person's contact by the account's names too (`personMaskings.ts`) —, apart
 * from them those it writes on a record made again alone and those its owner
 * stopped comparing, each field with when the last masking of it ended, and
 * the objects an erasure wrote to, with when the last such run ended.
 */
export function changedSince(
  marks: readonly DataChangeMark[],
  checkpoint: Pick<OrgCheckpoint, 'readFrom' | 'objects' | 'ignoredFields'> &
    Partial<Pick<OrgCheckpoint, 'takenAt'>>,
): ChangedSince {
  const read = readOf(checkpoint);
  const since = maskedOnTheAccount(marks, checkpoint.objects)
    .filter((mark) => endedAfterRead(mark, read))
    .map((mark) => endedByNow(mark));
  const compared = new Map<string, string>();
  const standIns = new Map<string, string>();
  const setAside = new Map<string, string>();
  for (const object of checkpoint.objects) {
    for (const field of comparedFields(
      object.objectApiName,
      object.fields,
      checkpoint.ignoredFields,
    )) {
      compared.set(
        `${object.objectApiName}.${field}`.toLowerCase(),
        `${object.objectApiName}.${field}`,
      );
    }
    // A masking of the total price of an opportunity product changed its unit
    // price too, which is the one a rewind would write back.
    for (const [other, field] of spokenForFields(object.objectApiName, object.fields)) {
      const named = compared.get(`${object.objectApiName}.${field}`.toLowerCase());
      if (named !== undefined)
        compared.set(`${object.objectApiName}.${other}`.toLowerCase(), named);
    }
    // Its unit price set aside by its owner, a product is made again with the
    // total one, which a masking of either changed. Kept apart: a product
    // still in the org is given neither back.
    for (const [kept, standIn] of standInFields(
      object.objectApiName,
      object.fields,
      checkpoint.ignoredFields,
    )) {
      const named = `${object.objectApiName}.${standIn}`;
      standIns.set(named.toLowerCase(), named);
      standIns.set(`${object.objectApiName}.${kept}`.toLowerCase(), named);
    }
    for (const [name, named] of setAsideNames(object, checkpoint.ignoredFields)) {
      if (!standIns.has(name)) setAside.set(name, named);
    }
  }
  const masked = new Set<string>();
  const madeAgain = new Set<string>();
  const notCompared = new Set<string>();
  let last: string | undefined;
  const maskedAt: Record<string, string> = {};
  const erased = new Set<string>();
  let erasedAt: string | undefined;
  for (const mark of since) {
    if (mark.kind === 'masked') {
      for (const field of mark.fields) {
        const named = compared.get(field.toLowerCase());
        const standIn = standIns.get(field.toLowerCase());
        const aside = setAside.get(field.toLowerCase());
        if (named !== undefined) masked.add(named);
        if (standIn !== undefined) madeAgain.add(standIn);
        if (aside !== undefined) notCompared.add(aside);
        for (const name of [named, standIn, aside]) {
          if (name === undefined) continue;
          maskedAt[name] = latest(maskedAt[name], mark.at);
          last = latest(last, mark.at);
        }
      }
    } else {
      for (const object of mark.objects) erased.add(object);
      erasedAt = latest(erasedAt, mark.at);
    }
  }
  return {
    ...(last !== undefined
      ? {
          maskedSince: {
            fields: [...masked].sort(),
            ...(madeAgain.size > 0 ? { madeAgain: [...madeAgain].sort() } : {}),
            ...(notCompared.size > 0 ? { notCompared: [...notCompared].sort() } : {}),
            at: last,
            maskedAt,
          },
        }
      : {}),
    ...(erasedAt !== undefined
      ? { erasedSince: { objects: [...erased].sort(), at: erasedAt } }
      : {}),
  };
}

/** When a checkpoint was read, from its first read to its last. */
export function readOf({
  readFrom,
  takenAt,
}: Pick<OrgCheckpoint, 'readFrom'> & Partial<Pick<OrgCheckpoint, 'takenAt'>>): ReadOfOrg {
  return { from: readFrom, ...(takenAt !== undefined ? { to: takenAt } : {}) };
}

/** The later of two moments, the first when there is one alone to compare. */
export function latest(a: string | undefined, b: string): string {
  return a === undefined || Date.parse(b) > Date.parse(a) ? b : a;
}

/**
 * The checkpoint a preview or a rewind acts on: the fields masked since set
 * aside with those its owner chose not to compare, unless it was asked to
 * give them back. Never written to the checkpoint's file.
 */
export function withMaskedAside<T extends Pick<OrgCheckpoint, 'ignoredFields'>>(
  checkpoint: T,
  maskedSince: RewindMaskedSince | undefined,
  acceptUnmask: boolean,
): T {
  if (maskedSince === undefined || acceptUnmask) return checkpoint;
  return {
    ...checkpoint,
    ignoredFields: unique([
      ...checkpoint.ignoredFields,
      ...withThoseSpokenFor(maskedSince.fields),
      ...(maskedSince.madeAgain ?? []),
    ]),
  };
}

/**
 * Of the fields masked since and set aside, what tells the records deleted
 * since that a rewind leaves in the recycle bin (`deletedBeforeMasking`,
 * `rewindDiff.ts`): their objects, and when the last masking of each ended
 * ({@link maskingEndOf}).
 */
export interface MaskedAside {
  /** The objects of the fields, by API name as the checkpoint names them. */
  objects: string[];
  /** The fields, by API name as the checkpoint names them, `Object.Field`. */
  fields: string[];
  /** When the last of the maskings ended, this machine's clock. */
  endedAt: string;
  /**
   * When the last masking of each object ended, by its name in lower case.
   * One without a date of its own is told by {@link endedAt}.
   */
  endedAtOf?: Readonly<Record<string, string>>;
}

/**
 * How long after a masking ended, on this machine's clock, a record deleted
 * is still taken for deleted before it, and how long before it began one that
 * moved for moved during it: the org stamps a record on its own clock, which
 * may run apart from this machine's.
 */
export const MASKING_CLOCK_MARGIN_MS = 5 * 60_000;

/** When the last masking of `objectApiName` ended, of the fields set aside: undefined when none is its own. */
export function maskingEndOf(
  aside: MaskedAside | undefined,
  objectApiName: string,
): string | undefined {
  const wanted = objectApiName.toLowerCase();
  if (!aside?.objects.some((name) => name.toLowerCase() === wanted)) return undefined;
  return aside.endedAtOf?.[wanted] ?? aside.endedAt;
}

/**
 * What a preview or a rewind leaves in the recycle bin of the fields masked
 * since: none when none was, or when it was asked to give them back, which
 * brings back what the bin holds as it holds it.
 */
export function maskedAsideOf(
  maskedSince: RewindMaskedSince | undefined,
  acceptUnmask: boolean,
): MaskedAside | undefined {
  if (maskedSince === undefined || acceptUnmask) return undefined;
  const { fields: compared, madeAgain = [], notCompared = [] } = maskedSince;
  const fields = [...compared, ...madeAgain, ...notCompared];
  const objectOf = (field: string): string => field.slice(0, field.indexOf('.'));
  const endedAtOf: Record<string, string> = {};
  for (const [field, at] of Object.entries(maskedSince.maskedAt ?? {})) {
    const object = objectOf(field).toLowerCase();
    endedAtOf[object] = latest(endedAtOf[object], at);
  }
  return { objects: unique(fields.map(objectOf)), fields, endedAt: maskedSince.at, endedAtOf };
}

/** What a preview says of the fields masked since, as it was asked. */
export function maskedSinceSaid(
  maskedSince: RewindMaskedSince | undefined,
  acceptUnmask: boolean,
): RewindMaskedSince | undefined {
  if (maskedSince === undefined) return undefined;
  return acceptUnmask ? { ...maskedSince, givenBack: true } : maskedSince;
}

/** A moment as a line says it, to the minute, UTC. */
export function minuteOf(at: string): string {
  return `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
}

/** What lifts the refusal of a rewind that predates an erasure, on every surface that asks. */
export const ERASED_LIFTED_BY =
  'accept it in the preview of the Checkpoint panel, or give --accept-erased to sandforge ' +
  'checkpoint rewind, to rewind all the same';

/** What lifts the refusal of a rewind asked for on a list something ended after. */
export const REWIND_NEW_LIST = 'preview it again, then accept what the new list says';

/**
 * The refusal of a rewind to a checkpoint taken before an erasure, not
 * accepted: the person's records would come back. `afterList` of one made
 * once the list accepted was read: the box ticked under it says nothing of it.
 */
export function erasedSinceRefusal(
  orgName: string,
  erasedSince: RewindErasedSince,
  nothingDone: string,
  afterList = false,
): CheckpointRefusal {
  const { objects, at } = erasedSince;
  return {
    code: 'REWIND_PREDATES_ERASURE',
    message:
      `DataOps erased a person's records from ${orgName} (${objects.join(', ')}) on ` +
      `${minuteOf(at)}, after ` +
      (afterList
        ? 'the list you accepted was read: the checkpoint may still hold them'
        : 'this checkpoint was taken: it may still hold them') +
      ', and a rewind would bring them back from the recycle bin, make them again or give them ' +
      `their values back. Rewind refused; ${afterList ? REWIND_NEW_LIST : ERASED_LIFTED_BY}. ` +
      nothingDone,
    reasons: [{ code: 'erasedSince', names: objects, at, ...(afterList ? { afterList } : {}) }],
  };
}
