/**
 * What putting records back does to the masking runs that stopped part way.
 *
 * A run that stopped keeps where it got, and a resume reads on from there: it
 * takes every record behind it for masked. A restore, or a rewind, puts the
 * values of some of those back, so a resume would leave them in clear and say
 * it completed. Each record is looked at just before it is written:
 *
 * - of a run of whole objects that is done with it, the place is forgotten,
 *   and the next run of the template masks every record;
 * - of a run in slices, it goes on the list of its slice (`refusedRows.ts`),
 *   which the resume of the set masks before anything else, with the key the
 *   slice was masked with;
 * - a record a run has still to reach is masked by its resume as it is. In
 *   the rest of the slice a run stopped in, that is one its snapshot holds: a
 *   record that was in the recycle bin as it was taken goes on the list too;
 * - a record a rewind makes again, under a new Id no run has read, has the
 *   runs done with its object read on past what they had read.
 */

import type { AnonymizationTemplateRule } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { ACCOUNT, isPersonAccountField } from '../../core/common/platformRecords.js';
import { maskingEndOf, type MaskedAside } from '../checkpoint/dataChangeMarks.js';
import { saveAnswersOf } from '../checkpoint/saveAnswers.js';
import type { RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { compareIds, idKey } from '../forge/sample/sampleRank.js';
import type { DataOpsVoice } from './dataOpsAutomation.js';
import {
  behindOf,
  endedBy,
  type MaskingCheckpointStore,
  type MaskingProgress,
} from './MaskingCheckpointStore.js';
import type { MaskingJournals } from './maskingWriteAhead.js';
import { personAccountRules } from './personAccountMasking.js';
import type {
  BackupSet,
  BackupSetObject,
  BackupSetStore,
  BackupSlice,
} from './slices/backupSet.js';
import { RefusedRows, type RefusedRowsFiles } from './slices/refusedRows.js';

/** What the result of a restore says once it made a masking run start over. */
export const RUN_FORGOTTEN =
  'where a masking of these records had stopped is forgotten: run it again, and it masks ' +
  'every record';

/** What became of a masking left stopped, as the code the panel words it by and what its words hold. */
export interface MaskingNotice {
  code: string;
  params: Record<string, string | number>;
}

/** How many characters of an Id say its object. */
const KEY_PREFIX = 3;

/** Rows of a slice's snapshot read at a time, to tell those it holds. */
const ROWS_PER_READ = 1000;

/** A record about to be put back. */
export interface RowPutBack {
  id: string;
  /** The fields the org holds otherwise, which the write puts back; absent when they were not read. */
  fields?: readonly string[];
}

/** Where the masking runs of an org that stopped are kept. */
export interface RunsPutBackDeps {
  orgId: string;
  /** The handler's checkpoints, which name the templates. */
  checkpoints: MaskingCheckpointStore;
  /** Its journals: that of a run killed outright is adopted first, or the next reading would bring its place back. */
  journals: Pick<MaskingJournals, 'adopted'>;
  /** The rules a run of a template masks with, when they are known: it keeps its place when none of their fields is put back. */
  rulesOf?: (templateId: string) => readonly AnonymizationTemplateRule[] | undefined;
  sets: Pick<BackupSetStore, 'list' | 'get' | 'save'>;
  /** The backups' files, which a set of slices needs: without them, no set was ever taken. */
  files?: RefusedRowsFiles;
  /** Told of the records put back in clear that a masking had gone past: what a preview counts. */
  inClear?: InClear;
  /** These deps as a preview has them, `inClear` told: see {@link RunsPutBack.rehearsed}. */
  rehearsal?: (inClear: InClear) => RunsPutBackDeps;
}

/** Told of records of an object put back in clear, by Id. */
export type InClear = (objectApiName: string, ids: readonly string[]) => void;

/** What becomes of the masking runs records are put back behind, counted. */
export interface RunsTouched {
  /** Whether where a run of whole objects stopped is forgotten. */
  forgotten: boolean;
  /** Whether a journal was left on the disk: which objects its run went through is not known. */
  unread: boolean;
  /** Per set of slices, how many records its resume masks again. */
  maskAgain: ReadonlyMap<string, number>;
  /** Per set held to a filter, how many its resume reads again, and may leave. */
  readAgain: ReadonlyMap<string, number>;
  /** Per object of a set held to a filter, how many records back from the recycle bin it never read. */
  neverRead: ReadonlyArray<{ setId: string; objectApiName: string; records: number }>;
}

/**
 * How the resume and the giving up of a set are asked for, in the words of
 * whoever reads it.
 *
 * @param does - What the resume does with the records.
 * @param leaves - What giving the set up does with them.
 */
function waysOf(
  voice: DataOpsVoice | undefined,
  onCommandLine: boolean,
  does = 'masks them',
  leaves = 'leaves them as they are now',
): string {
  if (voice === 'page') return `Resume, on the Masking tab, ${does}, and Abandon ${leaves}`;
  if (onCommandLine) {
    return (
      `sandforge dataops anonymize, run again as it was with --resume, ${does}, and with ` +
      `--abandon ${leaves}`
    );
  }
  return (
    `Resume on the DataOps panel, or sandforge dataops anonymize --resume, ${does}, and ` +
    `giving it up ${leaves}`
  );
}

/** What stops an act before it puts back records a stopped masking could not be told of. */
export class MaskingUntold extends Error {
  /**
   * @param objectApiName - Their object, when the act knows it.
   * @param left - Why it could not be told.
   */
  constructor(
    objectApiName: string | undefined,
    readonly left: string,
  ) {
    super(
      `No more${objectApiName === undefined ? '' : ` ${objectApiName}`} records were put back: a masking left stopped on this org would ` +
        `leave them unmasked once resumed. ${left}. Then start this again.`,
    );
    this.name = 'MaskingUntold';
  }
}

/** The masking runs of an org that stopped, as one restore puts records back. */
export class RunsPutBack {
  /** The sets of slices of the org left open: no other opens while a restore holds the org. */
  private open: string[] | undefined;
  private readonly adopted = new Set<string>();
  /** The templates whose journal was left on the disk, to be read again. */
  private readonly unread = new Set<string>();
  private forgotten = false;
  /** Per slice, by its snapshot, the records on its list, by their first fifteen characters. */
  private readonly listed = new Map<string, Set<string>>();
  /** Per slice, by its snapshot, the records the snapshots of its range hold, once read. */
  private readonly held = new Map<string, Set<string>>();
  /** The objects of a set, `set/object`, whose reading this restore had go on past their last slice. */
  private readonly goingOn = new Set<string>();
  /** The records made again, by their new Ids: values they are given once made count them once. */
  private readonly made = new Set<string>();
  /** Per set, how many of its records are to be masked again. */
  private readonly toMaskAgain = new Map<string, number>();
  /** Per set, how many records its resume reads again with the filter it is held to, and may leave. */
  private readonly toReadAgain = new Map<string, number>();
  /** Per object of a set held to a filter, the records back from the recycle bin none of its slices holds. */
  private readonly neverRead = new Map<
    string,
    { setId: string; object: string; ids: Set<string> }
  >();

  constructor(private readonly deps: RunsPutBackDeps) {}

  /**
   * Note records of an object just before they are put back.
   *
   * @param undeleted - Whether they come back from the recycle bin, with the
   *   values they were deleted with.
   * @param heldAt - An instant the org held those values at, or each was
   *   deleted after: a run that did nothing since had left them as they are,
   *   masked or to come.
   * @throws When what a resume needs could not be kept: the records are then
   *   not to be written, or the resume would leave them in clear.
   */
  async before(
    objectApiName: string,
    rows: readonly RowPutBack[],
    undeleted = false,
    heldAt?: string,
  ): Promise<void> {
    if (rows.length === 0) return;
    const { orgId, checkpoints } = this.deps;
    for (const templateId of checkpoints.templatesOf(orgId)) {
      const left = this.adopt(templateId);
      const rules = this.deps.rulesOf?.(templateId) ?? [];
      const ids = rows
        .filter(({ fields }) => !fields || mayMask(rules, objectApiName, fields))
        .map(({ id }) => id);
      if (left !== undefined && ids.length > 0) throw new MaskingUntold(objectApiName, left);
      if (checkpoints.forgetPutBack(orgId, templateId, objectApiName, ids, heldAt)) {
        this.forgotten = true;
      }
    }
    await this.eachOpen(objectApiName, async (set) => {
      if (endedBy(set.lastActivityAt, heldAt)) return;
      await this.noteInSet(set, objectApiName, rows, undeleted);
    });
  }

  /**
   * As {@link before}, of records about to be made again, whose Ids the org
   * has not given yet. They come after every record it holds: a run still
   * reading the object reads them, and one done with it is to go on.
   *
   * @param rows - The fields each is made with.
   */
  async beforeCreate(objectApiName: string, rows: ReadonlyArray<readonly string[]>): Promise<void> {
    if (rows.length === 0) return;
    const { orgId, checkpoints } = this.deps;
    for (const templateId of checkpoints.templatesOf(orgId)) {
      const left = this.adopt(templateId);
      const rules = this.deps.rulesOf?.(templateId) ?? [];
      if (!rows.some((fields) => mayMask(rules, objectApiName, fields))) continue;
      if (left !== undefined) throw new MaskingUntold(objectApiName, left);
      if (checkpoints.forgetMadeAgain(orgId, templateId, objectApiName)) this.forgotten = true;
    }
    await this.eachOpen(objectApiName, async (set) => {
      const { entry, masked, key } = entryOf(set, objectApiName);
      if (!entry || (!entry.done && !this.goingOn.has(key))) return;
      const noted = rows.filter((fields) => holdsMasked(masked, fields)).length;
      if (noted === 0) return;
      entry.done = false;
      this.goingOn.add(key);
      this.noted(set, entry, 0, noted);
    });
  }

  /**
   * Adopt the journal of a template, once: why it was left on the disk, when
   * it was. Its run may have gone past the records about to be put back, and
   * a later reading would take it at its word.
   */
  private adopt(templateId: string): string | undefined {
    if (this.adopted.has(templateId)) return undefined;
    let left: string | undefined;
    this.deps.journals.adopted(this.deps.orgId, templateId, (why) => {
      left = why;
    });
    if (left === undefined) this.adopted.add(templateId);
    if (left === undefined) this.unread.delete(templateId);
    else this.unread.add(templateId);
    return left;
  }

  /** The new Ids of records {@link beforeCreate} was told of. */
  madeAgain(ids: readonly string[]): void {
    for (const id of ids) this.made.add(idKey(id));
  }

  /** Have `note` note records of an object in each masking set of the org left open. */
  private async eachOpen(
    objectApiName: string,
    note: (set: BackupSet) => Promise<void>,
  ): Promise<void> {
    const { orgId, sets } = this.deps;
    this.open ??= sets
      .list(orgId)
      .filter((set) => set.kind === 'masking' && set.state === 'open')
      .map((set) => set.setId);
    for (const setId of this.open) {
      const set = sets.get(setId);
      if (!set) continue;
      try {
        await note(set);
      } catch (err: unknown) {
        throw new Error(
          `No more ${objectApiName} records were put back: the masking in slices ${setId} is ` +
            'still open, and those it has to mask again could not be noted — ' +
            `${extractErrorMessage(err)}. Free room on the disk and restore again, or give ` +
            'that masking up first.',
          { cause: err },
        );
      }
    }
  }

  /**
   * These runs for a preview to tell of what an act would put back: nothing
   * told to them is kept, and the act finds them as they are.
   *
   * @param inClear - Told of each record that would come back in clear though
   *   a run had gone past it, and of one again for each run.
   */
  rehearsed(inClear: InClear): RunsPutBack[] {
    const { rehearsal } = this.deps;
    return rehearsal ? [new RunsPutBack(rehearsal(inClear))] : [];
  }

  /** What became of the runs told, as {@link lines} says it. */
  counts(): RunsTouched {
    return {
      forgotten: this.forgotten,
      unread: this.unread.size > 0,
      maskAgain: this.toMaskAgain,
      readAgain: this.toReadAgain,
      neverRead: [...this.neverRead.values()].map(({ setId, object, ids }) => ({
        setId,
        objectApiName: object,
        records: ids.size,
      })),
    };
  }

  /** Whether a run is to start over, a set to mask again what was put back, or to leave some of it. */
  get touched(): boolean {
    return (
      this.forgotten ||
      this.toMaskAgain.size > 0 ||
      this.toReadAgain.size > 0 ||
      this.neverRead.size > 0
    );
  }

  /**
   * The objects the runs left stopped have gone through, wholly or in part: of
   * any other, a record that comes back is read by the resume as it is.
   *
   * @param heldAt - As {@link before} takes it: a set that did nothing since
   *   had left what comes back as it is.
   */
  goneThrough(heldAt?: string): string[] {
    const { orgId, checkpoints, sets } = this.deps;
    // A journal left on the disk is tried again by `before`, which refuses then.
    for (const templateId of checkpoints.templatesOf(orgId)) this.adopt(templateId);
    const open = sets
      .list(orgId)
      .filter(
        (set) =>
          set.kind === 'masking' && set.state === 'open' && !endedBy(set.lastActivityAt, heldAt),
      );
    return [
      ...new Set(
        [...checkpoints.progressOn(orgId), ...open.flatMap((set) => set.objects)].map(
          ({ objectApiName }) => objectApiName,
        ),
      ),
    ];
  }

  /** What the result of a restore adds, `; …`; empty when it touched no run. */
  sentence(voice: DataOpsVoice | undefined, onCommandLine: boolean): string {
    return this.lines(voice, onCommandLine)
      .map((line) => `; ${line}`)
      .join('');
  }

  /** What became of each run touched, a line each. */
  lines(voice: DataOpsVoice | undefined, onCommandLine: boolean): string[] {
    const sets = [...this.toMaskAgain].map(
      ([setId, count]) =>
        `the masking in slices ${setId} is still open, and ${count} of the records it had ` +
        `handled hold their values again: ${waysOf(voice, onCommandLine)}`,
    );
    const readAgain = [...this.toReadAgain].map(([setId, count]) => {
      const one = count === 1;
      const does = one
        ? "reads it again with the run's filter and masks it if the filter still chooses it"
        : "reads them again with the run's filter and masks those it still chooses";
      const leaves = one ? 'leaves it as it is now' : undefined;
      return (
        `the masking in slices ${setId}, held to a filter, is still open, and ${count} ` +
        `record${one ? '' : 's'} it is to read again ${one ? 'holds its' : 'hold their'} ` +
        `values: ${waysOf(voice, onCommandLine, does, leaves)}`
      );
    });
    const left = [...this.neverRead.values()].map(({ setId, object, ids }) => {
      const one = ids.size === 1;
      return (
        `${ids.size} ${object} record${one ? '' : 's'} came back from the recycle bin that the ` +
        `masking in slices ${setId}, held to a filter, never read: its resume leaves ` +
        `${one ? 'it as it is' : 'them as they are'}, and once it is done, a new run with the ` +
        `same filter masks ${one ? 'it if the filter keeps it' : 'those the filter keeps'}`
      );
    });
    return [...(this.forgotten ? [RUN_FORGOTTEN] : []), ...sets, ...readAgain, ...left];
  }

  /** The same, line for line, as the panel words them. */
  notices(): MaskingNotice[] {
    const counted = (count: number) => ({ count, formatted: count });
    return [
      ...(this.forgotten ? [{ code: 'MASKING_STARTS_OVER', params: {} }] : []),
      ...[...this.toMaskAgain].map(([set, count]) => ({
        code: 'MASKING_SET_MASKS_AGAIN',
        params: { set, ...counted(count) },
      })),
      ...[...this.toReadAgain].map(([set, count]) => ({
        code: 'MASKING_SET_READS_AGAIN',
        params: { set, ...counted(count) },
      })),
      ...[...this.neverRead.values()].map(({ setId, object, ids }) => ({
        code: 'MASKING_SET_NEVER_READ',
        params: { set: setId, object, ...counted(ids.size) },
      })),
    ];
  }

  /**
   * As {@link before}, of records about to come back from the recycle bin
   * whose object is not said: told by the characters their Ids begin with,
   * the same as those of the records a run went through, or as the org's
   * describe gave them of an object it found empty.
   *
   * @param aside - Of a rewind that sets masked fields aside, what it leaves
   *   in the recycle bin: of its objects, it brings back none deleted before
   *   the last masking of that object it knows of ended.
   * @param heldAt - As {@link before} takes it: of the two, the later counts.
   */
  async beforeUndelete(
    ids: readonly string[],
    aside?: MaskedAside,
    heldAt?: string,
  ): Promise<void> {
    if (ids.length === 0) return;
    const { orgId, checkpoints, sets } = this.deps;
    // The journal of a run killed outright may alone hold what it went through.
    for (const templateId of checkpoints.templatesOf(orgId)) {
      const left = this.adopt(templateId);
      if (left !== undefined) throw new MaskingUntold(undefined, left);
    }
    const objects = new Map<string, string>();
    const know = (objectApiName: string, id: string | undefined): void => {
      if (id !== undefined) objects.set(id.slice(0, KEY_PREFIX), objectApiName);
    };
    for (const progress of checkpoints.progressOn(orgId)) {
      know(progress.objectApiName, progress.afterId ?? progress.keyPrefix);
    }
    for (const set of sets.list(orgId)) {
      for (const { objectApiName, slices, keyPrefix } of set.objects) {
        know(objectApiName, slices[0]?.lastId ?? keyPrefix);
      }
    }
    for (const [prefix, objectApiName] of objects) {
      const rows = ids.filter((id) => id.startsWith(prefix)).map((id) => ({ id }));
      const after = [maskingEndOf(aside, objectApiName), heldAt]
        .filter((at) => at !== undefined)
        .sort((a, b) => Date.parse(a) - Date.parse(b));
      await this.before(objectApiName, rows, true, after.at(-1));
    }
  }

  /** Put on the lists of a set's slices the records of `rows` they had masked. */
  private async noteInSet(
    set: BackupSet,
    objectApiName: string,
    rows: readonly RowPutBack[],
    undeleted: boolean,
  ): Promise<void> {
    const { entry, masked, key } = entryOf(set, objectApiName);
    const { files, checkpoints } = this.deps;
    if (!entry || !files) return;
    const progress = checkpoints.progressInSet(set, entry.objectApiName);
    const perSlice = new Map<BackupSlice, PutBackIn>();
    const past: string[] = [];
    for (const { id, fields } of rows) {
      // Put back in fields the run does not mask, it stays masked.
      if (fields && !holdsMasked(masked, fields)) continue;
      const slice = sliceHolding(entry, id);
      if (slice === undefined) {
        // Past its last slice: read by the resume, unless every row was in a slice.
        const counted = this.goingOn.has(key) && this.made.has(idKey(id));
        if ((entry.done || this.goingOn.has(key)) && !counted) past.push(id);
        continue;
      }
      if (slice.state === 'pending') continue;
      const of = perSlice.get(slice) ?? putBackIn(slice, progress);
      perSlice.set(slice, of);
      if (of.handled(id)) of.ids.push(id);
      else if (undeleted && !of.sentAgain(id)) of.toCome.push(id);
    }
    let noted = 0;
    if (past.length > 0) {
      this.deps.inClear?.(entry.objectApiName, past);
      entry.done = false;
      this.goingOn.add(key);
    }
    const lists = new RefusedRows(files, entry.objectApiName);
    for (const [slice, of] of perSlice) {
      const held =
        entry.where !== undefined || of.toCome.length > 0
          ? await this.heldIn(files, entry, slice)
          : undefined;
      // The rest of the slice is masked from its snapshot, which holds no
      // record that was in the recycle bin as it was taken.
      const ids = [...of.ids, ...of.toCome.filter((id) => !held?.has(idKey(id)))];
      const fresh = await this.notListed(lists, slice, ids);
      // Held to a filter, a run masks the rows its snapshots hold, and no
      // other of their range: whether one that comes back meets the filter
      // is not known here.
      const mine = entry.where === undefined ? fresh : fresh.filter((id) => held?.has(idKey(id)));
      if (undeleted && mine.length < fresh.length) {
        const left = this.neverRead.get(key) ?? {
          setId: set.setId,
          object: entry.objectApiName,
          ids: new Set<string>(),
        };
        this.neverRead.set(key, left);
        for (const id of fresh) if (!held?.has(idKey(id))) left.ids.add(idKey(id));
      }
      if (mine.length === 0) continue;
      this.deps.inClear?.(entry.objectApiName, mine);
      await lists.add(slice, mine);
      for (const id of mine) this.listed.get(slice.snapshotId)?.add(idKey(id));
      slice.putBack = (slice.putBack ?? 0) + mine.length;
      takeOff(slice, mine.length, undeleted);
      noted += mine.length;
    }
    if (noted + past.length > 0) this.noted(set, entry, noted, past.length);
  }

  /**
   * Keep what was noted in a set, and how many more of its records its resume
   * masks again, or reads again.
   *
   * @param listed - The records now on the lists of its slices, which the
   *   resume masks by Id.
   * @param past - Those past its last slice, read with the run's filter when
   *   it has one: whether each still meets it is not known here.
   */
  private noted(set: BackupSet, entry: BackupSetObject, listed: number, past: number): void {
    this.deps.sets.save(set);
    const count = (of: Map<string, number>, records: number): void => {
      if (records > 0) of.set(set.setId, (of.get(set.setId) ?? 0) + records);
    };
    const filtered = entry.where !== undefined;
    count(this.toMaskAgain, listed + (filtered ? 0 : past));
    count(this.toReadAgain, filtered ? past : 0);
  }

  /** Of `ids`, those a slice's list does not name yet. */
  private async notListed(
    lists: RefusedRows,
    slice: BackupSlice,
    ids: readonly string[],
  ): Promise<string[]> {
    let listed = this.listed.get(slice.snapshotId);
    if (!listed) {
      listed = new Set((await lists.idsOf(slice)).map(idKey));
      this.listed.set(slice.snapshotId, listed);
    }
    const known = listed;
    return ids.filter((id) => !known.has(idKey(id)));
  }

  /** The records the snapshots of a slice's range hold: its own, and those of its rows created late. */
  private async heldIn(
    files: RefusedRowsFiles,
    entry: BackupSetObject,
    slice: BackupSlice,
  ): Promise<ReadonlySet<string>> {
    const known = this.held.get(slice.snapshotId);
    if (known) return known;
    const held = new Set<string>();
    for (const one of entry.slices) {
      if ((one !== slice && one.lateOf !== slice.index) || one.state === 'pending') continue;
      const rows = await files.batches(one.snapshotId, entry.objectApiName, ROWS_PER_READ);
      for await (const batch of rows ?? []) {
        for (const row of batch) if (typeof row.Id === 'string') held.add(idKey(row.Id));
      }
    }
    this.held.set(slice.snapshotId, held);
    return held;
  }
}

/** What is put back in the range of one slice, by what its set's resume does with it. */
interface PutBackIn {
  /** The records it is done with, which it would leave in clear. */
  ids: string[];
  /** The records back from the recycle bin it has still to come to, if its snapshot holds them. */
  toCome: string[];
  handled: (id: string) => boolean;
  /** Whether it reads a record again by Id, wherever it stopped. */
  sentAgain: (id: string) => boolean;
}

/** Nothing put back yet in the range of a slice, whose run got as far as `progress` says. */
function putBackIn(slice: BackupSlice, progress: MaskingProgress | undefined): PutBackIn {
  const again = { refused: progress?.refused ?? [], unconfirmed: progress?.unconfirmed };
  const handledOnceDone = behindOf({ ...again, done: true });
  return {
    ids: [],
    toCome: [],
    // Of the slice the run stopped in, up to its position alone.
    handled:
      slice.state === 'masking' && progress
        ? behindOf({
            ...again,
            done: false,
            afterId: progress.slice?.index === slice.index ? progress.afterId : undefined,
          })
        : handledOnceDone,
    sentAgain: (id) => !handledOnceDone(id),
  };
}

/**
 * Whether a run of these rules may write one of `fields` of an object, by
 * their names: as far as is known, when the rules are not. Of an account, the
 * fields its person accounts hold as contacts, and every field only they
 * hold: a run masks some of those its template never names.
 */
function mayMask(
  rules: readonly AnonymizationTemplateRule[],
  objectApiName: string,
  fields: readonly string[],
): boolean {
  if (rules.length === 0) return true;
  const prefix = `${objectApiName.toLowerCase()}.`;
  const patterns = [...rules, ...personAccountRules(rules)].map((r) =>
    r.fieldPattern.toLowerCase(),
  );
  const isAccount = objectApiName.toLowerCase() === ACCOUNT.toLowerCase();
  return (
    patterns.includes('*') ||
    fields.some(
      (field) =>
        patterns.includes(`${prefix}${field.toLowerCase()}`) ||
        (isAccount && isPersonAccountField(field)),
    )
  );
}

/** An object of a set, the fields its run reads to mask, and what names it in one restore. */
function entryOf(
  set: BackupSet,
  objectApiName: string,
): { entry: BackupSetObject | undefined; masked: string[] | undefined; key: string } {
  const wanted = objectApiName.toLowerCase();
  const entry = set.objects.find((o) => o.objectApiName.toLowerCase() === wanted);
  const masked = entry?.select?.split(',').map((field) => field.trim().toLowerCase());
  return { entry, masked, key: `${set.setId}/${wanted}` };
}

/** Whether one of `fields` is among those a run masks, as far as they are known. */
function holdsMasked(masked: readonly string[] | undefined, fields: readonly string[]): boolean {
  return !masked || fields.some((field) => masked.includes(field.toLowerCase()));
}

/** The slice of an object a record's Id falls in, those of late rows left out: their range is another's. */
function sliceHolding(entry: BackupSetObject, id: string): BackupSlice | undefined {
  return entry.slices.find(
    (slice) =>
      !slice.late &&
      (slice.lastId === undefined || compareIds(id, slice.lastId) <= 0) &&
      (slice.afterId === undefined || compareIds(id, slice.afterId) > 0),
  );
}

/** Take rows now on a slice's list off the counts they were in: each row of a slice is in one. */
function takeOff(slice: BackupSlice, rows: number, undeleted: boolean): void {
  let left = rows;
  const counts = [
    ...(undeleted ? (['deletedSince'] as const) : []),
    'masked' as const,
    'nothingToMask' as const,
  ];
  for (const count of counts) {
    const taken = Math.min(left, slice[count]);
    slice[count] -= taken;
    left -= taken;
  }
}

/** The writes of an org an act puts records back through. */
interface WritesBack {
  update: RemovalOrg['update'];
  create?(objectApiName: string, records: Array<Record<string, unknown>>): Promise<unknown>;
}

/**
 * What a rewind, its undo or a removal writes through, `runs` told of each
 * record before it is put back: an update sends the fields the org holds
 * otherwise, a create those a record it deleted is made again with.
 *
 * @param aside - What a rewind leaves in the recycle bin of the fields
 *   masked since, when it sets them aside.
 * @param heldAt - As {@link RunsPutBack.before} takes it.
 */
export function tellingRuns<Org extends WritesBack>(
  runs: Pick<RunsPutBack, 'before' | 'beforeUndelete' | 'beforeCreate' | 'madeAgain'>,
  org: Org,
  undelete: (ids: string[]) => Promise<unknown>,
  aside?: MaskedAside,
  heldAt?: string,
): { org: Org; undelete: (ids: string[]) => Promise<unknown> } {
  const told = Object.create(org) as Org;
  told.update = async (objectApiName, records, condition) => {
    await runs.before(
      objectApiName,
      records.flatMap(({ Id, ...fields }) =>
        typeof Id === 'string' ? [{ id: Id, fields: Object.keys(fields) }] : [],
      ),
      false,
      heldAt,
    );
    return org.update(objectApiName, records, condition);
  };
  if (org.create) {
    told.create = async (objectApiName, records) => {
      await runs.beforeCreate(
        objectApiName,
        records.map((record) => Object.keys(record).filter((field) => record[field] !== null)),
      );
      const answer = await org.create?.(objectApiName, records);
      runs.madeAgain(
        saveAnswersOf(answer).flatMap(({ success, id }) =>
          success === true && typeof id === 'string' ? [id] : [],
        ),
      );
      return answer;
    };
  }
  return {
    org: told,
    undelete: async (ids) => {
      await runs.beforeUndelete(ids, aside, heldAt);
      return undelete(ids);
    },
  };
}
