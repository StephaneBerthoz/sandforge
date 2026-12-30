/**
 * Which record of the target each source record a saved configuration wrote
 * became, kept across its runs: what a later run points a lookup at.
 *
 * A run links what it writes within itself (`SyncRunLinks`): a contact under
 * an account the same run wrote names the account's copy. A delta run, or any
 * later run of the configuration, wrote no account, and sent its contacts with
 * the source's account id, which names nothing in the target: refused, or held
 * back. Every write of a run now adds here the source id of each record it
 * created, upserted or linked to a record the target held, with its id in the
 * target, and the next run reads them before its first object. A removal of a
 * run forgets the records it deleted: a lookup never names a copy that is gone
 * by the removal's doing. The contact of a person account is kept with its
 * account, which the platform deletes it with: no run creates it, so no
 * removal names it, and its pair goes with the account's.
 *
 * Kept on disk, one file per configuration under `sync-links/` — in the
 * extension's storage directory, or the directory the command line's `--store`
 * names — never in globalState, which VS Code writes whole on every change.
 * Appended to as each object's write answers, a line per write and a line per
 * removal that forgot something, so a window that closes under a run keeps
 * what it wrote so far, and a line cut short by it is left out when the file
 * is read. Ids alone, never a value of a record.
 *
 * A line names its two orgs as its run did, by the registry's id in the panel
 * and by an alias on the command line, and by the Organization Id of each,
 * where known, which is what they are found again by: told by the aliases
 * alone, a configuration run again under another alias of the same orgs found
 * no pair, and inserted every record a second time. A source refreshed under
 * one of its aliases is found by that alias, its records keeping their ids,
 * and then by its others, by what the file says of each. A line written before
 * 1.96.0 holds the aliases alone, and is found under them, until a run under
 * them that knows the ids says which orgs they are ({@link SyncIdMap.sayOrgs}).
 *
 * A record a run created whose lookup at an object written after it, in a
 * cycle, the run left unset — stopped, or failed, before its pass of the
 * cycle, or refused there — is kept with the lookups it is owed, in the very
 * line of its pair: the next run of an insert leaves the record as already
 * copied, and sets them (`owedLookups`). Kept apart, a window closed between
 * the two lines left the pair without the debt, and the lookup unset for good;
 * in one line, a line cut short loses both, and the next run is refused for a
 * record no pair names. A line says the debts paid.
 *
 * Bounded: past {@link SYNC_LINKS_COMPACT_BYTES}, and past twice what it still
 * said the last time, the file is written again whole with what it still says,
 * and past {@link SYNC_LINKS_MAX_PAIRS} pairs the oldest go first, with what
 * they were owed.
 */

import { appendFile, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import * as z from 'zod';
import { withFileHeldAsync } from '../../core/storage/fileLock.js';
import { sayUnknownLine } from '../../core/storage/unreadKept.js';
import {
  OWNER_ONLY_DIR_MODE,
  OWNER_ONLY_FILE_MODE,
  makeOwnerOnlyDir,
  shutOwnerOnly,
} from '../../core/storage/ownerOnlyFiles.js';
import { ORGANIZATION_ID, type OrganizationIds } from './replacedOrgs.js';
import {
  betweenSameOrgs,
  idsBesideNames,
  mayBeOfRemoval,
  sameNames,
  withSourcesBefore,
  type RunOrgs,
} from './runOrganization.js';

/** The directory, under the store, that the configurations' files go in. */
export const SYNC_LINKS_DIR = 'sync-links';

/** The most pairs one configuration keeps: what the oldest go past. */
export const SYNC_LINKS_MAX_PAIRS = 200_000;

/** The size of a file, in bytes, past which it is written again whole. */
export const SYNC_LINKS_COMPACT_BYTES = 16 * 1024 * 1024;

/** The two orgs a configuration ran between: its pairs are kept for them alone. */
export type SyncLinkOrgs = RunOrgs;

/**
 * What is kept with the contact of a person account, linked to the one the
 * target holds: the platform writes that one with its account, and deletes it
 * with it.
 */
export interface SyncPersonPair {
  /** Its account, by its id in the target: forgotten, it takes the pair along. */
  account: string;
}

/** A source record and its record in the target, by their ids. */
export type SyncLinkPair = readonly [sourceId: string, targetId: string, person?: SyncPersonPair];

/**
 * A lookup a record a run created went without, owed by the next run of its
 * configuration: see the module's comment.
 */
export interface SyncOwedLookup {
  /** The record that lacks it, by its id in the target. */
  target: string;
  /** The lookup, by API name. */
  field: string;
  /** The record it names, by its source id. */
  parent: string;
  /**
   * The source record of the record that lacks it, as its pair names it:
   * given by {@link SyncIdMapStore.owed}, never kept with the debt.
   */
  source?: string;
}

/** A copy another stands for: the source record, the copy the platform deleted, and the other. */
export type SyncCopyReplaced = readonly [source: string, was: string, now: string];

/**
 * What a run reads and adds to of the records earlier runs of its
 * configuration wrote: see the module's comment.
 */
export interface SyncIdMapStore {
  /**
   * The records earlier runs wrote between these orgs, by the first fifteen
   * characters of their source id; `null` for a configuration that keeps none.
   */
  load(configId: string, orgs: SyncLinkOrgs): Promise<ReadonlyMap<string, string> | null>;
  /**
   * Add what one write of `objectApiName` wrote or, `linked`, linked to a
   * record the target held.
   */
  record(
    configId: string,
    orgs: SyncLinkOrgs,
    objectApiName: string,
    pairs: readonly SyncLinkPair[],
    linked?: boolean,
    owed?: readonly SyncOwedLookup[],
  ): Promise<void>;
  /**
   * The lookups records of earlier runs between these orgs are owed, by
   * object: of records a run created, whose pair is still kept, each until a
   * run says it paid. Absent from a store that keeps none.
   */
  owed?(configId: string, orgs: SyncLinkOrgs): Promise<ReadonlyMap<string, SyncOwedLookup[]>>;
  /**
   * Say paid the lookups of `objectApiName` named: set by the run `setBy` —
   * whose removal, giving them back empty, owes them again
   * ({@link SyncLinkForgetter.reopenOwed}) —, or, without it, owed no longer:
   * found holding a value, or their record gone. Absent from a store that
   * keeps none.
   */
  settleOwed?(
    configId: string,
    orgs: SyncLinkOrgs,
    objectApiName: string,
    paid: ReadonlyArray<Pick<SyncOwedLookup, 'target' | 'field'>>,
    setBy?: string,
  ): Promise<void>;
  /**
   * Of the records earlier runs wrote between these orgs, those whose pair is
   * a link to a record the target held, which no run created: by the first
   * fifteen characters of their source id. A second run said "already copied
   * by an earlier run" of an account the first had linked. Absent from a
   * store that keeps no such mark.
   */
  linked?(configId: string, orgs: SyncLinkOrgs): Promise<ReadonlySet<string>>;
  /**
   * Forget the records in the target a delta run deleted, as the source had
   * deleted theirs (`SyncLinkForgetter.forget`). Absent from a store that
   * keeps nothing to forget.
   */
  forget?(configId: string, orgs: SyncLinkOrgs, targetIds: readonly string[]): Promise<number>;
  /**
   * Say which copies of an earlier run others now stand for, the platform
   * having deleted them as a run wrote what they hang on (`syncLateTies`):
   * told after the pairs of those others, for {@link SyncLinkForgetter.broughtBack}.
   * Absent from a store that keeps none.
   */
  replaced?(
    configId: string,
    orgs: SyncLinkOrgs,
    objectApiName: string,
    replaced: readonly SyncCopyReplaced[],
  ): Promise<void>;
  /**
   * The objects whose records earlier runs wrote without the contact of a
   * person account were looked for already (`personLookupsLeftEmpty`), in
   * lower case: once an object and pair of orgs, so that a lookup someone
   * emptied since stays so. Absent from a store that keeps none.
   */
  personsLooked?(configId: string, orgs: SyncLinkOrgs): Promise<ReadonlySet<string>>;
  /** Say those of `objectApiNames` looked for, what they are owed kept. */
  notePersonsLooked?(
    configId: string,
    orgs: SyncLinkOrgs,
    objectApiNames: readonly string[],
  ): Promise<void>;
}

/** What a removal of a run tells the configuration's pairs. */
export interface SyncLinkForgetter {
  /**
   * `orgs` with what their source was to the runs of the configuration, as its
   * pairs say (`withSourcesBefore`): what the rest of what it keeps between
   * them is found by. Absent from a store that does not say.
   */
  withSources?(configId: string, orgs: SyncLinkOrgs): Promise<SyncLinkOrgs>;
  /**
   * Forget the pairs whose record in the target is one of `targetIds`, and
   * those of the contacts of person accounts among them, gone with them.
   *
   * @returns How many were forgotten.
   */
  forget(configId: string, orgs: SyncLinkOrgs, targetIds: readonly string[]): Promise<number>;
  /**
   * Point the source records whose copy was one of `targetIds` at it again: a
   * removal took it out of the recycle bin, where the platform had put it as
   * the run wrote another in its place ({@link SyncIdMapStore.replaced}).
   * Left without, the next run copied the record beside it. Absent from a
   * store that keeps none.
   *
   * @returns How many are the copies they were.
   */
  broughtBack?(configId: string, orgs: SyncLinkOrgs, targetIds: readonly string[]): Promise<number>;
  /**
   * The pairs kept of the contacts of person accounts whose account in the
   * target is one of `accountIds`. Absent from a store that keeps none.
   */
  personsOf?(
    configId: string,
    orgs: SyncLinkOrgs,
    accountIds: readonly string[],
  ): Promise<SyncLinkPair[]>;
  /**
   * Owe again the lookups the run `runId` set on `targetIds`, which a removal
   * of that run gave back the values they held before it — empty: the next
   * run of the configuration sets them again. Absent from a store that keeps
   * none.
   *
   * @returns How many lookups are owed again.
   */
  reopenOwed?(
    configId: string,
    orgs: SyncLinkOrgs,
    runId: string,
    targetIds: readonly string[],
  ): Promise<number>;
}

/** A file of a directory, with its size in bytes. */
interface FileEntry {
  name: string;
  size: number;
}

/** File-system operations the store needs, injected so it stays testable. */
export interface SyncIdMapDeps {
  /** The directory the store's own directory goes in. */
  storagePath: string;
  readFile: (filePath: string) => Promise<string>;
  writeFile: (filePath: string, content: string) => Promise<void>;
  /** Add to the end of a file, creating it when it is not there. */
  appendFile: (filePath: string, content: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  mkdir: (dirPath: string) => Promise<void>;
  rm: (filePath: string) => Promise<void>;
  /** The files directly in a directory, with their sizes; none when it is not there. */
  listFiles: (dirPath: string) => Promise<FileEntry[]>;
  /**
   * Run a change to a file with no other process changing it in between: a
   * pair another run added as this one wrote the file again whole went with
   * the old file, and the next run created its record twice. Run as it is
   * when absent.
   */
  held?: <T>(filePath: string, change: () => Promise<T>) => Promise<T>;
  /** The pairs kept at most; {@link SYNC_LINKS_MAX_PAIRS} unless a test sets another. */
  maxPairs?: number;
  /** The size past which a file is compacted; {@link SYNC_LINKS_COMPACT_BYTES} unless a test sets another. */
  compactBytes?: number;
}

/** A Salesforce id, as every id kept is. */
const idSchema = z.string().regex(/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/);
const orgSchema = z.string().min(1).max(200);
/** An org's Organization Id beside its name; one that does not read is left out, never the line. */
const organizationSchema = z.string().regex(ORGANIZATION_ID).optional().catch(undefined);
/** The two orgs of a line: the names its run gave them, and the Organization Id of each it knew. */
const betweenShape = {
  s: orgSchema,
  t: orgSchema,
  si: organizationSchema,
  ti: organizationSchema,
};
/** An object's or a field's API name. */
const nameSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/);

/** A line per write: the pairs of one object, between two orgs. */
const pairsSchema = z.object({
  ...betweenShape,
  o: nameSchema,
  p: z.array(z.tuple([idSchema, idSchema])).max(50_000),
  /** Links to records the target held, which the run did not create; absent on a line it wrote. */
  l: z.literal(true).optional(),
  /** Of them, the contacts of person accounts, each with its account in the target. */
  w: z
    .array(z.object({ c: idSchema, a: idSchema }))
    .max(50_000)
    .optional(),
  /** The lookups records of the line are owed, each its record, its field and the source id named. */
  d: z
    .array(z.tuple([idSchema, nameSchema, idSchema]))
    .max(1_000_000)
    .optional(),
});

/** A run's id, as a run file names it. */
const runIdSchema = z.string().min(1).max(200);

/**
 * A line per payment: the owed lookups of one object a run set (`r`, the
 * run), or found set or gone.
 */
const settledSchema = z.object({
  ...betweenShape,
  o: nameSchema,
  x: z.array(z.tuple([idSchema, nameSchema])).max(1_000_000),
  r: runIdSchema.optional(),
});

/** A line per removal that gave back empty lookups a run had set: owed again. */
const reopenedSchema = z.object({
  ...betweenShape,
  u: runIdSchema,
  i: z.array(idSchema).max(1_000_000),
});

/** A line of the copies of one object others now stand for: see {@link SyncIdMapStore.replaced}. */
const replacedSchema = z.object({
  ...betweenShape,
  o: nameSchema,
  m: z.array(z.tuple([idSchema, idSchema, idSchema])).max(50_000),
});

/** A line per removal: the records in the target it took. */
const forgetSchema = z.object({
  ...betweenShape,
  f: z.array(idSchema).max(1_000_000),
});

/** A line per run that looked for the records left without the contact of a person account: their objects. */
const personsLookedSchema = z.object({
  ...betweenShape,
  c: z.array(nameSchema).max(10_000),
});

/**
 * A line of a run that found pairs kept between its two orgs, no line saying
 * these under the names it gave them: which orgs the names were then, of the
 * lines before it that gave them alone, and for a run under other names.
 */
const metSchema = z.object({ ...betweenShape, n: z.literal(true) });

/** An id by its first fifteen characters: the case-sensitive id both forms share. */
function idKey(id: string): string {
  return id.slice(0, 15);
}

/** Whether an id kept is the one given, whichever length each is written in. */
function idsAlike(kept: string | undefined, now: string): boolean {
  return kept !== undefined && idKey(kept) === idKey(now);
}

/** A configuration id as it goes into a file name: letters, digits, `_` and `-`, the rest as `_`. */
function fileSegment(configId: string): string {
  return configId.replace(/[^A-Za-z0-9_-]/g, '_');
}

/** A JSON line, or undefined for one that does not parse: a line a closed window cut short. */
function parseLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** What a line keeps with a pair, of the contact of a person account: none for another. */
function personLine([, contact, person]: SyncLinkPair): Array<{ c: string; a: string }> {
  return person !== undefined && idSchema.safeParse(person.account).success
    ? [{ c: contact, a: person.account }]
    : [];
}

/** The two orgs as a line of a file names them: an id the name itself says is not written twice. */
function betweenLine(orgs: SyncLinkOrgs): z.infer<z.ZodObject<typeof betweenShape>> {
  const {
    sourceOrgId: s,
    targetOrgId: t,
    sourceOrganizationId: si,
    targetOrganizationId: ti,
  } = orgs;
  return {
    s,
    t,
    ...(si !== undefined && si !== s ? { si } : {}),
    ...(ti !== undefined && ti !== t ? { ti } : {}),
  };
}

/** The two orgs of what a file holds, one object for each two it names. */
interface KeptOrgs extends SyncLinkOrgs {
  /** What tells them from the others of the file: each by its Organization Id, or its name without one. */
  key: string;
}

/** One pair as a file holds it once read: its orgs, its object, its ids. */
interface KeptPair {
  orgs: KeptOrgs;
  o: string;
  source: string;
  target: string;
  /** A link to a record the target held. */
  linked?: true;
  /** Set on the contact of a person account. */
  person?: SyncPersonPair;
  /** The copy this one stands for, which the platform deleted. */
  was?: string;
}

/** One owed lookup as a file holds it once read: its orgs, its object, and itself. */
interface KeptOwed extends SyncOwedLookup {
  orgs: KeptOrgs;
  o: string;
  /** The run that set it: paid, until a removal of that run gives it back. */
  paidBy?: string;
}

/** What a file says once read: see {@link readPairs}. */
interface FileRead {
  pairs: Map<string, KeptPair>;
  /** The lookups owed and not paid, by orgs, record and field. */
  owed: Map<string, KeptOwed>;
  /** The objects {@link SyncIdMapStore.personsLooked} answers, by orgs. */
  personsLooked: Map<string, { orgs: KeptOrgs; c: Set<string> }>;
  /** The orgs its lines name. */
  orgs: OrgsOfFile;
  /** Its whole lines this version does not know, as they stand. */
  unread: string[];
}

/** An owed lookup's key: its orgs' own, its record, its field, a field named in any case. */
function owedKey(orgsKey: string, target: string, field: string): string {
  return `${orgsKey}|${idKey(target)}|${field.toLowerCase()}`;
}

/** A line of a file, as the kind it reads as. */
type FileLine =
  | { kind: 'pairs'; line: z.infer<typeof pairsSchema> }
  | { kind: 'settled'; line: z.infer<typeof settledSchema> }
  | { kind: 'reopened'; line: z.infer<typeof reopenedSchema> }
  | { kind: 'replaced'; line: z.infer<typeof replacedSchema> }
  | { kind: 'personsLooked'; line: z.infer<typeof personsLookedSchema> }
  | { kind: 'forget'; line: z.infer<typeof forgetSchema> }
  | { kind: 'met'; line: z.infer<typeof metSchema> };

/**
 * A line read as one of the kinds a file holds, or undefined for one that
 * does not read: cut short, or whole and of a kind this version does not
 * know, which is said, as one of `file`, and given to `unread`.
 */
function lineOf(text: string, file: string, unread: string[]): FileLine | undefined {
  if (text.trim() === '') return undefined;
  const value = parseLine(text);
  const pairs = pairsSchema.safeParse(value);
  if (pairs.success) return { kind: 'pairs', line: pairs.data };
  const settled = settledSchema.safeParse(value);
  if (settled.success) return { kind: 'settled', line: settled.data };
  const reopened = reopenedSchema.safeParse(value);
  if (reopened.success) return { kind: 'reopened', line: reopened.data };
  const replaced = replacedSchema.safeParse(value);
  if (replaced.success) return { kind: 'replaced', line: replaced.data };
  const looked = personsLookedSchema.safeParse(value);
  if (looked.success) return { kind: 'personsLooked', line: looked.data };
  const forget = forgetSchema.safeParse(value);
  if (forget.success) return { kind: 'forget', line: forget.data };
  const met = metSchema.safeParse(value);
  if (met.success) return { kind: 'met', line: met.data };
  if (value !== undefined) unread.push(text);
  sayUnknownLine(file, value);
  return undefined;
}

/**
 * Give each line that names its orgs without their Organization Ids those of
 * the next line under the same two names that says them: the run that wrote
 * it had taken what was kept under these names for its own.
 */
function meetLaterIds(lines: readonly FileLine[]): void {
  const later = new Map<string, Pick<z.infer<typeof metSchema>, 'si' | 'ti'>>();
  for (let at = lines.length - 1; at >= 0; at--) {
    const { line } = lines[at];
    const names = JSON.stringify([line.s, line.t]);
    line.si ??= later.get(names)?.si;
    line.ti ??= later.get(names)?.ti;
    later.set(names, { si: line.si, ti: line.ti });
  }
}

/** The orgs the lines of a file name, each two of them once: see {@link KeptOrgs}. */
class OrgsOfFile {
  private readonly byNames = new Map<string, KeptOrgs>();
  /** Of the orgs of a line, the keys of those that are theirs. */
  private readonly theirKeys = new Map<KeptOrgs, ReadonlySet<string>>();

  /** @param lines - Every line of the file: what a name was then is told by all of them. */
  constructor(lines: readonly FileLine[]) {
    for (const { line } of lines) this.of(line);
  }

  /** Each two orgs the file names, by each two names it gives them. */
  all(): KeptOrgs[] {
    return [...this.byNames.values()];
  }

  /** The two orgs of a line. */
  of({ s, t, si, ti }: Pick<z.infer<typeof metSchema>, 's' | 't' | 'si' | 'ti'>): KeptOrgs {
    const names = JSON.stringify([
      [s, si],
      [t, ti],
    ]);
    const known = this.byNames.get(names);
    if (known) return known;
    const orgs = { sourceOrgId: s, targetOrgId: t, ...idsBesideNames({ source: si, target: ti }) };
    // Two names of one org share its key: what is kept under one is found, and
    // written over, under the other.
    const kept = { ...orgs, key: idsKey(si ?? s, ti ?? t) ?? names };
    this.byNames.set(names, kept);
    return kept;
  }

  /**
   * What of the file is between the two orgs of `orgs`, whatever their source
   * was before ({@link withSourcesBefore}), told once for each two it names.
   *
   * @param same - What tells it: {@link mayBeOfRemoval} of what a removal took.
   */
  between(
    orgs: SyncLinkOrgs,
    same: (kept: SyncLinkOrgs, orgs: SyncLinkOrgs) => boolean = betweenSameOrgs,
  ): (kept: { orgs: KeptOrgs }) => boolean {
    const all = this.all();
    const known = withSourcesBefore(orgs, all);
    const theirs = new Set(all.filter((one) => same(one, known)));
    return (kept) => theirs.has(kept.orgs);
  }

  /** The keys of the orgs that are those of a line. */
  keysOf(orgs: KeptOrgs): ReadonlySet<string> {
    const known = this.theirKeys.get(orgs);
    if (known) return known;
    const isTheirs = this.between(orgs);
    const keys = new Set(this.all().flatMap((one) => (isTheirs({ orgs: one }) ? [one.key] : [])));
    this.theirKeys.set(orgs, keys);
    return keys;
  }
}

/** The key of two orgs by their Organization Ids, or nothing when either is not known by one. */
function idsKey(source: string, target: string): string | undefined {
  return ORGANIZATION_ID.test(source) && ORGANIZATION_ID.test(target)
    ? `${idKey(source)}>${idKey(target)}`
    : undefined;
}

/**
 * What a file says, every org pair's: each source record's last record in the
 * target, by its orgs and source id, oldest first, and the lookups owed and
 * not paid. Forgotten records are left out, with what they were owed; a
 * line cut short is skipped, and a whole one this version does not know is
 * said, as one of `file`.
 */
function readPairs(text: string, file: string): FileRead {
  const kept: FileRead['pairs'] = new Map();
  const owed: FileRead['owed'] = new Map();
  const personsLooked: FileRead['personsLooked'] = new Map();
  const unread: string[] = [];
  const lines = text.split('\n').flatMap((line) => lineOf(line, file, unread) ?? []);
  meetLaterIds(lines);
  const orgsOfFile = new OrgsOfFile(lines);
  for (const read of lines) {
    const orgs = orgsOfFile.of(read.line);
    if (read.kind === 'pairs') {
      const { o, p, l, w, d } = read.line;
      const persons = new Map((w ?? []).map(({ c, a }) => [idKey(c), { account: a }]));
      for (const [source, target] of p) {
        const key = `${orgs.key}|${idKey(source)}`;
        // Taken out and put back: the order is the order last written.
        kept.delete(key);
        kept.set(key, {
          orgs,
          o,
          source,
          target,
          ...(l === true ? { linked: true as const } : {}),
          ...(persons.has(idKey(target)) ? { person: persons.get(idKey(target)) } : {}),
        });
      }
      for (const [target, field, parent] of d ?? []) {
        owed.set(owedKey(orgs.key, target, field), { orgs, o, target, field, parent });
      }
    } else if (read.kind === 'settled') {
      const { x, r } = read.line;
      const keys = orgsOfFile.keysOf(orgs);
      for (const [target, field] of x) {
        for (const orgsKey of keys) {
          const key = owedKey(orgsKey, target, field);
          const debt = owed.get(key);
          if (!debt) continue;
          if (r === undefined) owed.delete(key);
          else debt.paidBy = r;
        }
      }
    } else if (read.kind === 'reopened') {
      const { u, i } = read.line;
      const back = new Set(i.map(idKey));
      const isTheirs = orgsOfFile.between(orgs);
      for (const debt of owed.values()) {
        if (isTheirs(debt) && debt.paidBy === u && back.has(idKey(debt.target))) {
          delete debt.paidBy;
        }
      }
    } else if (read.kind === 'replaced') {
      const keys = orgsOfFile.keysOf(orgs);
      for (const [source, was, now] of read.line.m) {
        for (const orgsKey of keys) {
          const pair = kept.get(`${orgsKey}|${idKey(source)}`);
          if (pair && idKey(pair.target) === idKey(now)) pair.was = was;
        }
      }
    } else if (read.kind === 'personsLooked') {
      const of = personsLooked.get(orgs.key) ?? { orgs, c: new Set<string>() };
      for (const name of read.line.c) of.c.add(name.toLowerCase());
      personsLooked.set(orgs.key, of);
    } else if (read.kind === 'forget') {
      const gone = new Set(read.line.f.map(idKey));
      const isTheirs = orgsOfFile.between(orgs);
      for (const [key, pair] of kept) {
        if (isTheirs(pair) && gone.has(idKey(pair.target))) kept.delete(key);
      }
      for (const [key, debt] of owed) {
        if (isTheirs(debt) && gone.has(idKey(debt.target))) owed.delete(key);
      }
    }
  }
  return { pairs: kept, owed, personsLooked, orgs: orgsOfFile, unread };
}

/** The pairs a file keeps between `orgs`, by the key of each source record, the last written last. */
function pairsBetween(read: FileRead, orgs: SyncLinkOrgs): Map<string, KeptPair> {
  const isTheirs = read.orgs.between(orgs);
  const pairs = new Map<string, KeptPair>();
  for (const pair of read.pairs.values()) {
    if (!isTheirs(pair)) continue;
    // Kept twice, under its orgs' ids and under their names alone, or from a
    // source before its refresh and since: the last stands.
    pairs.delete(idKey(pair.source));
    pairs.set(idKey(pair.source), pair);
  }
  return pairs;
}

/**
 * The store over Node's file system, under `storagePath`: the extension's
 * storage directory, or the command line's `--store`. Its folder and every
 * file in it are their owner's alone, where the platform keeps such modes
 * (`ownerOnlyFiles`): the pairs name records of both orgs. A folder an
 * earlier version left open is shut as it is written to or listed.
 */
export function nodeSyncIdMap(storagePath: string): SyncIdMap {
  return new SyncIdMap({
    storagePath,
    readFile: (filePath) => readFile(filePath, 'utf8'),
    writeFile: (filePath, content) =>
      writeFile(filePath, content, { encoding: 'utf8', mode: OWNER_ONLY_FILE_MODE }),
    appendFile: (filePath, content) =>
      appendFile(filePath, content, { encoding: 'utf8', mode: OWNER_ONLY_FILE_MODE }),
    rename: (from, to) => rename(from, to),
    mkdir: (dirPath) => makeOwnerOnlyDir(dirPath),
    rm: (filePath) => rm(filePath, { force: true }),
    // A file of a hundred thousand pairs takes seconds to write again.
    held: (filePath, change) =>
      withFileHeldAsync(filePath, change, { staleMs: 60_000, waitMs: 180_000 }),
    listFiles: async (dirPath) => {
      let names: string[];
      try {
        names = await readdir(dirPath);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
      }
      await shutOwnerOnly(dirPath, OWNER_ONLY_DIR_MODE);
      const files: FileEntry[] = [];
      for (const name of names) {
        const info = await stat(path.join(dirPath, name)).catch(() => undefined);
        if (info?.isFile()) files.push({ name, size: info.size });
      }
      return files;
    },
  });
}

/**
 * The records each saved configuration's runs wrote, by source id: see the
 * module's comment.
 */
export class SyncIdMap implements SyncIdMapStore, SyncLinkForgetter {
  private readonly dir: string;
  private readonly maxPairs: number;
  private readonly compactBytes: number;
  /** The size its last rewrite left each file at, for those left past {@link compactBytes}. */
  private readonly leftAt = new Map<string, number>();
  /** Changes to the files one after the other: two at once would lose one. */
  private queue: Promise<unknown> = Promise.resolve();

  /** @param deps - Injected storage path and file-system operations. */
  constructor(private readonly deps: SyncIdMapDeps) {
    this.dir = path.join(deps.storagePath, SYNC_LINKS_DIR);
    this.maxPairs = deps.maxPairs ?? SYNC_LINKS_MAX_PAIRS;
    this.compactBytes = deps.compactBytes ?? SYNC_LINKS_COMPACT_BYTES;
  }

  private fileOf(configId: string): string {
    return path.join(this.dir, `${fileSegment(configId)}.ndjson`);
  }

  /** Run one change after those before it, whatever they ended on. */
  private inTurn<T>(configId: string, change: () => Promise<T>): Promise<T> {
    const { held } = this.deps;
    const next = this.queue.then(() => (held ? held(this.fileOf(configId), change) : change()));
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * What a configuration's file says, or nothing when there is none.
   *
   * @throws When the file is there and cannot be read: taken for empty, a
   *   run would send its lookups with the source's ids and say nothing.
   */
  private async read(configId: string): Promise<FileRead> {
    let text: string;
    try {
      text = await this.deps.readFile(this.fileOf(configId));
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        return readPairs('', '');
      }
      throw err;
    }
    return readPairs(text, this.fileOf(configId));
  }

  /** See {@link SyncIdMapStore.load}. */
  async load(configId: string, orgs: SyncLinkOrgs): Promise<ReadonlyMap<string, string>> {
    await this.queue;
    const pairs = pairsBetween(await this.read(configId), orgs);
    return new Map([...pairs].map(([source, { target }]) => [source, target]));
  }

  /** See {@link SyncIdMapStore.linked}. */
  async linked(configId: string, orgs: SyncLinkOrgs): Promise<ReadonlySet<string>> {
    await this.queue;
    const pairs = pairsBetween(await this.read(configId), orgs);
    return new Set([...pairs].flatMap(([source, { linked }]) => (linked ? [source] : [])));
  }

  /** See {@link SyncIdMapStore.owed}. */
  async owed(configId: string, orgs: SyncLinkOrgs): Promise<ReadonlyMap<string, SyncOwedLookup[]>> {
    await this.queue;
    const read = await this.read(configId);
    // A debt stands while its record is the copy a run created of its source
    // record: not once a removal forgot it, nor once another copy, or a link
    // to a record the target held, took its place.
    /** The source record of each record a run created, by the key of the record's id. */
    const created = new Map<string, string>();
    for (const pair of pairsBetween(read, orgs).values()) {
      if (!pair.linked) created.set(idKey(pair.target), pair.source);
    }
    const isTheirs = read.orgs.between(orgs);
    const byObject = new Map<string, SyncOwedLookup[]>();
    for (const debt of read.owed.values()) {
      const { o, target, field, parent, paidBy } = debt;
      const source = created.get(idKey(target));
      if (!isTheirs(debt) || source === undefined || paidBy !== undefined) continue;
      const list = byObject.get(o) ?? [];
      list.push({ target, field, parent, source });
      byObject.set(o, list);
    }
    return byObject;
  }

  /**
   * See {@link SyncIdMapStore.record}. A pair whose ids do not read as ids is
   * left out, and so is a debt that is not of a record the line pairs, as the
   * run created it: a link is owed nothing.
   */
  record(
    configId: string,
    orgs: SyncLinkOrgs,
    objectApiName: string,
    pairs: readonly SyncLinkPair[],
    linked = false,
    owed: readonly SyncOwedLookup[] = [],
  ): Promise<void> {
    const valid = pairs.filter(
      ([source, target]) =>
        idSchema.safeParse(source).success && idSchema.safeParse(target).success,
    );
    if (valid.length === 0) return Promise.resolve();
    /** The debts of each record paired, by its id's key. */
    const debts = new Map<string, Array<[string, string, string]>>();
    for (const { target, field, parent } of linked ? [] : owed) {
      if (!idSchema.safeParse(target).success || !idSchema.safeParse(parent).success) continue;
      if (!nameSchema.safeParse(field).success) continue;
      const list = debts.get(idKey(target)) ?? [];
      list.push([target, field, parent]);
      debts.set(idKey(target), list);
    }
    return this.inTurn(configId, async () => {
      await this.deps.mkdir(this.dir);
      const file = this.fileOf(configId);
      for (let at = 0; at < valid.length; at += 50_000) {
        const slice = valid.slice(at, at + 50_000);
        const p = slice.map(([source, target]): [string, string] => [source, target]);
        const w = linked ? slice.flatMap(personLine) : [];
        const d = p.flatMap(([, target]) => debts.get(idKey(target)) ?? []);
        const line = {
          ...betweenLine(orgs),
          o: objectApiName,
          p,
          ...(linked ? { l: true as const } : {}),
          ...(w.length > 0 ? { w } : {}),
          ...(d.length > 0 ? { d } : {}),
        };
        await this.deps.appendFile(file, `${JSON.stringify(line)}\n`);
      }
      await this.keepWithinBounds(configId);
    });
  }

  /** See {@link SyncIdMapStore.settleOwed}. Nothing is written when none of them reads. */
  settleOwed(
    configId: string,
    orgs: SyncLinkOrgs,
    objectApiName: string,
    paid: ReadonlyArray<Pick<SyncOwedLookup, 'target' | 'field'>>,
    setBy?: string,
  ): Promise<void> {
    const by = setBy !== undefined && runIdSchema.safeParse(setBy).success ? setBy : undefined;
    const x = paid.flatMap(({ target, field }): Array<[string, string]> =>
      idSchema.safeParse(target).success && nameSchema.safeParse(field).success
        ? [[target, field]]
        : [],
    );
    if (x.length === 0 || !nameSchema.safeParse(objectApiName).success) return Promise.resolve();
    return this.inTurn(configId, async () => {
      await this.deps.mkdir(this.dir);
      const file = this.fileOf(configId);
      for (let at = 0; at < x.length; at += 50_000) {
        const line = {
          ...betweenLine(orgs),
          o: objectApiName,
          x: x.slice(at, at + 50_000),
          ...(by !== undefined ? { r: by } : {}),
        };
        await this.deps.appendFile(file, `${JSON.stringify(line)}\n`);
      }
      await this.keepWithinBounds(configId);
    });
  }

  /** See {@link SyncIdMapStore.replaced}. */
  replaced(
    configId: string,
    orgs: SyncLinkOrgs,
    objectApiName: string,
    replaced: readonly SyncCopyReplaced[],
  ): Promise<void> {
    const m = replaced
      .filter((ids) => ids.every((id) => idSchema.safeParse(id).success))
      .map(([source, was, now]): [string, string, string] => [source, was, now]);
    if (m.length === 0 || !nameSchema.safeParse(objectApiName).success) return Promise.resolve();
    return this.inTurn(configId, async () => {
      await this.deps.mkdir(this.dir);
      for (let at = 0; at < m.length; at += 50_000) {
        const line = {
          ...betweenLine(orgs),
          o: objectApiName,
          m: m.slice(at, at + 50_000),
        };
        await this.deps.appendFile(this.fileOf(configId), `${JSON.stringify(line)}\n`);
      }
      await this.keepWithinBounds(configId);
    });
  }

  /** See {@link SyncLinkForgetter.broughtBack}. Nothing is written when none of them was replaced. */
  broughtBack(configId: string, orgs: SyncLinkOrgs, targetIds: readonly string[]): Promise<number> {
    const back = new Set(targetIds.map(idKey));
    return this.inTurn(configId, async () => {
      const read = await this.read(configId);
      const isTheirs = read.orgs.between(orgs, mayBeOfRemoval);
      const byObject = new Map<KeptOrgs, Map<string, Array<[string, string]>>>();
      let again = 0;
      for (const pair of read.pairs.values()) {
        const { o, source, was } = pair;
        if (was === undefined || !back.has(idKey(was)) || !isTheirs(pair)) continue;
        const objects = byObject.get(pair.orgs) ?? new Map<string, Array<[string, string]>>();
        const list = objects.get(o) ?? [];
        list.push([source, was]);
        byObject.set(pair.orgs, objects.set(o, list));
        again++;
      }
      for (const [named, objects] of byObject) {
        for (const [o, pairs] of objects) {
          for (let at = 0; at < pairs.length; at += 50_000) {
            const line = { ...betweenLine(named), o, p: pairs.slice(at, at + 50_000) };
            await this.deps.appendFile(this.fileOf(configId), `${JSON.stringify(line)}\n`);
          }
        }
      }
      if (again > 0) await this.keepWithinBounds(configId);
      return again;
    });
  }

  /** See {@link SyncIdMapStore.personsLooked}. */
  async personsLooked(configId: string, orgs: SyncLinkOrgs): Promise<ReadonlySet<string>> {
    await this.queue;
    const { personsLooked, orgs: named } = await this.read(configId);
    const theirs = [...personsLooked.values()].filter(named.between(orgs));
    return new Set(theirs.flatMap(({ c }) => [...c]));
  }

  /** See {@link SyncIdMapStore.notePersonsLooked}. */
  notePersonsLooked(
    configId: string,
    orgs: SyncLinkOrgs,
    objectApiNames: readonly string[],
  ): Promise<void> {
    const c = objectApiNames.filter((name) => nameSchema.safeParse(name).success);
    if (c.length === 0) return Promise.resolve();
    return this.inTurn(configId, async () => {
      await this.deps.mkdir(this.dir);
      const line = { ...betweenLine(orgs), c };
      await this.deps.appendFile(this.fileOf(configId), `${JSON.stringify(line)}\n`);
      await this.keepWithinBounds(configId);
    });
  }

  /** See {@link SyncLinkForgetter.reopenOwed}. Nothing is written when the run set none of them. */
  reopenOwed(
    configId: string,
    orgs: SyncLinkOrgs,
    runId: string,
    targetIds: readonly string[],
  ): Promise<number> {
    const back = new Set(targetIds.filter((id) => idSchema.safeParse(id).success).map(idKey));
    if (back.size === 0 || !runIdSchema.safeParse(runId).success) return Promise.resolve(0);
    return this.inTurn(configId, async () => {
      const named = new Map<KeptOrgs, Set<string>>();
      const read = await this.read(configId);
      const isTheirs = read.orgs.between(orgs, mayBeOfRemoval);
      let reopened = 0;
      for (const debt of read.owed.values()) {
        if (!isTheirs(debt)) continue;
        if (debt.paidBy !== runId || !back.has(idKey(debt.target))) continue;
        reopened++;
        named.set(debt.orgs, (named.get(debt.orgs) ?? new Set<string>()).add(debt.target));
      }
      if (reopened === 0) return 0;
      for (const [theirs, targets] of named) {
        const ids = [...targets];
        for (let at = 0; at < ids.length; at += 50_000) {
          const line = { ...betweenLine(theirs), u: runId, i: ids.slice(at, at + 50_000) };
          await this.deps.appendFile(this.fileOf(configId), `${JSON.stringify(line)}\n`);
        }
      }
      await this.keepWithinBounds(configId);
      return reopened;
    });
  }

  /** See {@link SyncLinkForgetter.personsOf}. */
  async personsOf(
    configId: string,
    orgs: SyncLinkOrgs,
    accountIds: readonly string[],
  ): Promise<SyncLinkPair[]> {
    await this.queue;
    const accounts = new Set(accountIds.map(idKey));
    const read = await this.read(configId);
    return [...read.pairs.values()]
      .filter(read.orgs.between(orgs, mayBeOfRemoval))
      .flatMap(({ source, target, person }): SyncLinkPair[] =>
        person !== undefined && accounts.has(idKey(person.account))
          ? [[source, target, person]]
          : [],
      );
  }

  /** See {@link SyncLinkForgetter.forget}. Nothing is written when none of them is kept. */
  forget(configId: string, orgs: SyncLinkOrgs, targetIds: readonly string[]): Promise<number> {
    const gone = new Set(targetIds.filter((id) => idSchema.safeParse(id).success).map(idKey));
    if (gone.size === 0) return Promise.resolve(0);
    return this.inTurn(configId, async () => {
      let forgotten = 0;
      const named = new Map<KeptOrgs, Set<string>>();
      const read = await this.read(configId);
      const isTheirs = read.orgs.between(orgs, mayBeOfRemoval);
      for (const pair of read.pairs.values()) {
        if (!isTheirs(pair)) continue;
        const withAccount = pair.person !== undefined && gone.has(idKey(pair.person.account));
        if (!withAccount && !gone.has(idKey(pair.target))) continue;
        forgotten++;
        named.set(pair.orgs, (named.get(pair.orgs) ?? new Set<string>()).add(pair.target));
      }
      if (forgotten === 0) return 0;
      for (const [theirs, targets] of named) {
        const line = { ...betweenLine(theirs), f: [...targets] };
        await this.deps.appendFile(this.fileOf(configId), `${JSON.stringify(line)}\n`);
      }
      await this.keepWithinBounds(configId);
      return forgotten;
    });
  }

  /**
   * Say which orgs the two names of a run are, by their Organization Ids, when
   * pairs are kept between them and no line says so: a version before 1.96.0
   * kept the names alone, a run that copies nothing writes no pair under the
   * aliases it was given, and a source refreshed goes by another id. The run
   * takes these pairs for its own, and another alias of its orgs finds them
   * from then on. Nothing is written when there are none, or no id is known.
   */
  sayOrgs(configId: string, orgs: SyncLinkOrgs): Promise<void> {
    const line = { ...betweenLine(orgs), n: true as const };
    if (line.si === undefined && line.ti === undefined) return Promise.resolve();
    return this.inTurn(configId, async () => {
      const read = await this.read(configId);
      const theirs = [...read.pairs.values()].filter(read.orgs.between(orgs));
      const says = (one: SyncLinkOrgs): boolean =>
        sameNames(one, orgs) &&
        (line.si === undefined || idsAlike(one.sourceOrganizationId, line.si)) &&
        (line.ti === undefined || idsAlike(one.targetOrganizationId, line.ti));
      const unsaid = theirs.some(
        ({ orgs: one }) =>
          sameNames(one, orgs) &&
          ((line.si !== undefined && one.sourceOrganizationId === undefined) ||
            (line.ti !== undefined && one.targetOrganizationId === undefined)),
      );
      if (theirs.length === 0 || (!unsaid && read.orgs.all().some(says))) return;
      await this.deps.appendFile(this.fileOf(configId), `${JSON.stringify(line)}\n`);
    });
  }

  /** See {@link SyncLinkForgetter.withSources}. */
  async withSources(configId: string, orgs: SyncLinkOrgs): Promise<SyncLinkOrgs> {
    await this.queue;
    return withSourcesBefore(orgs, (await this.read(configId)).orgs.all());
  }

  /**
   * The orgs a configuration's pairs are kept under, each two once, with how
   * many pairs: without an Organization Id where no run said it.
   */
  async namesOf(configId: string): Promise<ReadonlyMap<SyncLinkOrgs, number>> {
    const pairs = new Map<SyncLinkOrgs, number>();
    for (const { orgs } of (await this.read(configId)).pairs.values()) {
      pairs.set(orgs, (pairs.get(orgs) ?? 0) + 1);
    }
    return pairs;
  }

  /** Forget everything a configuration kept: it is no longer saved. */
  delete(configId: string): Promise<void> {
    return this.inTurn(configId, async () => {
      await this.deps.rm(this.fileOf(configId));
      this.leftAt.delete(this.fileOf(configId));
    });
  }

  /**
   * Write a configuration's file again whole, with what it still says, once
   * it is past its size: the oldest pairs past the most it keeps go, with
   * what they were owed. A line this version does not know goes first: read
   * again by the version that knows it, it says nothing over a later one.
   * Written beside it and renamed over it, so a window that stops mid-write
   * leaves the file as it was.
   *
   * A file whose content is itself past that size waits until it is twice as
   * large as it was left: read and written whole at each change, a file of a
   * hundred thousand pairs held the run up to two seconds a slice.
   */
  private async keepWithinBounds(configId: string): Promise<void> {
    const file = this.fileOf(configId);
    const name = path.basename(file);
    const size = (await this.deps.listFiles(this.dir)).find((f) => f.name === name)?.size ?? 0;
    if (size <= Math.max(this.compactBytes, 2 * (this.leftAt.get(file) ?? 0))) return;
    const read = await this.read(configId);
    const kept = [...read.pairs.values()].slice(-this.maxPairs);
    /** The debts not paid, by the orgs and record of each, which go in the line of its pair. */
    const debts = new Map<string, Array<[string, string, string]>>();
    /** Of them, those a run set, by orgs, object and run: said paid by it once more. */
    const paidBy = new Map<string, z.infer<typeof settledSchema>>();
    const recordKey = ({ orgs, target }: { orgs: KeptOrgs; target: string }): string =>
      `${orgs.key}|${idKey(target)}`;
    const keptPairs = new Set(kept.map(recordKey));
    for (const debt of read.owed.values()) {
      const { orgs, o, target, field, parent, paidBy: by } = debt;
      const key = recordKey(debt);
      const list = debts.get(key) ?? [];
      list.push([target, field, parent]);
      debts.set(key, list);
      if (by === undefined || !keptPairs.has(key)) continue;
      const paid = `${orgs.key}|${o}|${by}`;
      const line = paidBy.get(paid) ?? { ...betweenLine(orgs), o, x: [], r: by };
      line.x.push([target, field]);
      paidBy.set(paid, line);
    }
    // One line per run of pairs of the same orgs and object, in their order.
    const lines: Array<z.infer<typeof pairsSchema>> = [];
    let lastOrgs: KeptOrgs | undefined;
    for (const pair of kept) {
      const owed = debts.get(recordKey(pair)) ?? [];
      // Written once, with the pair that names the record last.
      debts.delete(recordKey(pair));
      const persons = personLine([pair.source, pair.target, pair.person]);
      const last = lines[lines.length - 1];
      if (
        last !== undefined &&
        lastOrgs === pair.orgs &&
        last.o === pair.o &&
        last.l === pair.linked &&
        last.p.length < 50_000
      ) {
        last.p.push([pair.source, pair.target]);
        if (persons.length > 0) (last.w ??= []).push(...persons);
        if (owed.length > 0) {
          // Added in place: a copy of the line's debts per pair was quadratic.
          last.d ??= [];
          for (const debt of owed) last.d.push(debt);
        }
        continue;
      }
      lastOrgs = pair.orgs;
      lines.push({
        ...betweenLine(pair.orgs),
        o: pair.o,
        p: [[pair.source, pair.target]],
        ...(pair.linked ? { l: true as const } : {}),
        ...(persons.length > 0 ? { w: persons } : {}),
        ...(owed.length > 0 ? { d: owed } : {}),
      });
    }
    // The copies replaced, after the pairs that name what stands for each.
    const replaced: Array<z.infer<typeof replacedSchema>> = [];
    let replacedOrgs: KeptOrgs | undefined;
    for (const { orgs, o, source, was, target } of kept) {
      if (was === undefined) continue;
      const last = replaced[replaced.length - 1];
      if (last?.o === o && replacedOrgs === orgs && last.m.length < 50_000) {
        last.m.push([source, was, target]);
      } else {
        replacedOrgs = orgs;
        replaced.push({ ...betweenLine(orgs), o, m: [[source, was, target]] });
      }
    }
    // The names of two orgs that no pair is kept under any more, first: they
    // tell nothing of the lines after them, and still find the pairs kept
    // under the others.
    const paired = new Set(kept.map(({ orgs }) => orgs));
    const met = read.orgs
      .all()
      .filter((one) => !paired.has(one) && one.sourceOrganizationId !== undefined)
      .map((one) => ({ ...betweenLine(one), n: true as const }));
    const written = `${file}.${process.pid}.tmp`;
    const looked = [...read.personsLooked.values()].map(({ orgs, c }) => ({
      ...betweenLine(orgs),
      c: [...c],
    }));
    const said = [...met, ...lines, ...replaced, ...paidBy.values(), ...looked];
    const content = [...read.unread, ...said.map((line) => JSON.stringify(line))]
      .map((line) => `${line}\n`)
      .join('');
    await this.deps.writeFile(written, content);
    await this.deps.rename(written, file);
    this.leftAt.set(file, Buffer.byteLength(content));
  }
}

/**
 * The store as a run reads it: only for a configuration still saved, as its
 * watermarks are (`SyncConfigStore.deltaStore`). A run of one that is not
 * saved, which nobody runs again, keeps nothing.
 *
 * @param map - Where the pairs are kept.
 * @param isSaved - Whether a configuration is saved under that id.
 * @param organizations - The Organization Ids of the run's two orgs, where it
 *   names them by aliases: what their pairs are kept with, and found again by.
 */
export function savedConfigIdMap(
  map: SyncIdMapStore,
  isSaved: (configId: string) => boolean,
  organizations: OrganizationIds = {},
): SyncIdMapStore {
  const ids = idsBesideNames(organizations);
  const withIds = (orgs: SyncLinkOrgs): SyncLinkOrgs => ({ ...ids, ...orgs });
  return {
    load: async (configId, orgs) => (isSaved(configId) ? map.load(configId, withIds(orgs)) : null),
    record: async (configId, orgs, objectApiName, pairs, linked, owed) => {
      if (isSaved(configId))
        await map.record(configId, withIds(orgs), objectApiName, pairs, linked, owed);
    },
    owed: async (configId, orgs) =>
      isSaved(configId) && map.owed ? map.owed(configId, withIds(orgs)) : new Map(),
    settleOwed: async (configId, orgs, objectApiName, paid, setBy) => {
      if (!isSaved(configId) || !map.settleOwed) return;
      if (setBy !== undefined)
        await map.settleOwed(configId, withIds(orgs), objectApiName, paid, setBy);
      else await map.settleOwed(configId, withIds(orgs), objectApiName, paid);
    },
    linked: async (configId, orgs) =>
      isSaved(configId) && map.linked ? map.linked(configId, withIds(orgs)) : new Set<string>(),
    forget: async (configId, orgs, targetIds) =>
      isSaved(configId) && map.forget ? map.forget(configId, withIds(orgs), targetIds) : 0,
    ...(map.replaced
      ? {
          replaced: async (
            configId: string,
            orgs: SyncLinkOrgs,
            objectApiName: string,
            replaced: readonly SyncCopyReplaced[],
          ) => {
            if (isSaved(configId))
              await map.replaced?.(configId, withIds(orgs), objectApiName, replaced);
          },
        }
      : {}),
    ...(map.personsLooked && map.notePersonsLooked
      ? {
          personsLooked: async (configId: string, orgs: SyncLinkOrgs) =>
            (isSaved(configId) ? await map.personsLooked?.(configId, withIds(orgs)) : undefined) ??
            new Set<string>(),
          notePersonsLooked: async (
            configId: string,
            orgs: SyncLinkOrgs,
            objectApiNames: readonly string[],
          ) => {
            if (isSaved(configId))
              await map.notePersonsLooked?.(configId, withIds(orgs), objectApiNames);
          },
        }
      : {}),
  };
}
