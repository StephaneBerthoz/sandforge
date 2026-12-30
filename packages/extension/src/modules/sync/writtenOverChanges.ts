/**
 * Whose the last change of a record a run wrote over was, for a removal that
 * gives those records their values from before: a Sync run's, a rewind's undo.
 *
 * A record someone changed once the run had ended stays as they made it. One
 * they changed while it was still writing was given its values from before all
 * the same, theirs written over without a word. Who last modified it tells,
 * by the rule the removal of what a run created keeps
 * (`changedWhileWriting`), with one difference: a record the run wrote over is
 * older than the run, so no change of it came "right after it was created".
 * An automation that dates such records anew is known by the records the run
 * created, which it reacted to, or by having been the last to modify nearly
 * everything the run wrote, created and written over. A slower one that wrote
 * to a part of them only leaves records that stay until the removal is told
 * to take what changed.
 *
 * Everything the run wrote is counted once, from the full lists its file
 * keeps, the first time a record someone else changed shows: a removal of a
 * run nobody touched asks the org nothing more. The count goes with the
 * removal's span (`ForgeRemovalSpan.counted`), under the run's own name, for
 * the next removal, which finds no more than what this one left.
 *
 * Of a run a later one wrote over, the org no longer says any of it: the
 * later run found it, record by record, before its first write
 * ({@link changedAsEarlierRunWrote}).
 */
import type { ForgeLastModified, ForgeRemovalSpan } from '@sandforge/shared';
import {
  ChangesWhileWriting,
  countsTelling,
  createdAlone,
  LAST_CHANGE_COLUMNS,
  lastChangeOf,
  LastModifiedCount,
  type LastChange,
  type RunPartNamed,
  type Wrote,
} from '../forge/changedWhileWriting.js';
import { changesBefore, type ChangesFound } from '../forge/changedBefore.js';
import { CLOCK_LEEWAY_MS, type RemovalOrg } from '../forge/ForgeRunRemoval.js';
import { readRecordsById, type OrgSession } from '../dataops/RecordRemoval.js';
import { aheadAt, type ClockReading } from './clockReadings.js';
import type { SyncRunKept } from './SyncRunCreations.js';
import { pausesOnOrgClock, type Stretch, type WritingPause } from './writingTimes.js';
import { orgAheadOf, writerOnce } from './SyncRunRestore.js';

/** What the last change of a record is read from. */
export const WHO_CHANGED_COLUMNS: readonly string[] = ['LastModifiedDate', 'LastModifiedById'];

/** The run a {@link WrittenOverChanges} is asked of. */
export interface WrittenOverRun {
  /** The name its removals count its records by (`RunPartNamed.part`). */
  part: string;
  /** How many records it created per object, whatever its removals took since. */
  created: NonNullable<RunPartNamed['created']>;
  /**
   * Every record it wrote over, whatever its removals gave back since, some
   * at a time; with those it created, said so, where `found` tells of both.
   */
  over: () => AsyncIterable<{
    readonly objectApiName: string;
    readonly ids: readonly string[];
    readonly created?: true;
  }>;
  /**
   * Who had last modified each of its records, and when, by key, as a later
   * run found them before it wrote over them: what the org says of them now is
   * that run's doing, and its removal's.
   */
  found?: HeldStamps;
  /**
   * What the run itself found changed of its records before it wrote to them
   * again: whose the last change of one is, where the org names the run's.
   */
  foundBefore?: ChangesFound;
  /** When it wrote, on the org's clock: read once, the first time it is needed. */
  wrote: () => Promise<Wrote>;
  /** Whether {@link wrote} tells pauses: what its own user changed is then looked at too. */
  paused?: boolean;
  /** The users it wrote as, by id: none for a run that did not keep its own. */
  users: readonly string[];
  /** Who it is taken to have written as when it kept none: the user the removal writes as. */
  writer: () => Promise<string | undefined>;
  /** What its earlier removals kept of themselves. */
  spans: readonly ForgeRemovalSpan[];
  /**
   * Its records someone changed while a call of it waited to go again, as it
   * kept them (`changedAsItWrote.ts`): a person's, whatever the org says.
   */
  changedAsItWrote?: readonly string[];
}

/** What a run found of the records it wrote over: see `SyncRunKept.heldBefore`. */
type HeldStamps = NonNullable<SyncRunKept['heldBefore']>;

/**
 * Whose a change is, when it is not the run's own: the target's automation's
 * by its user; or, `hand`, one a person signed in as the run's user made
 * between two of its calls (`Wrote.pauses`), or one the run was told of while
 * a call of it waited to go again ({@link WrittenOverRun.changedAsItWrote}).
 */
export type ChangeOfRecord =
  | { by: 'someone' }
  | { by: 'hand' }
  | { by: 'automation'; userId: string };

/** Whether a person made the change: a removal keeps the record as they left it. */
export function byAPerson(change: ChangeOfRecord | undefined): boolean {
  return change?.by === 'someone' || change?.by === 'hand';
}

/** The key of an id: its first fifteen characters. */
const keyOf = (id: string): string => id.slice(0, 15);

/** See the module's comment. */
export class WrittenOverChanges {
  private readonly verdicts = new Map<string, ChangeOfRecord>();
  private changes: ChangesWhileWriting | undefined;
  /** Who had last modified what the run created, as its removal counted it. */
  private ofCreated: readonly ForgeLastModified[] | undefined;
  private all: Promise<readonly ForgeLastModified[]> | undefined;
  /** What {@link counted} made, once it did. */
  private made: readonly ForgeLastModified[] | undefined;

  constructor(
    private readonly org: Pick<OrgSession, 'query'>,
    private readonly run: WrittenOverRun,
  ) {
    for (const id of run.changedAsItWrote ?? []) this.verdicts.set(keyOf(id), { by: 'hand' });
  }

  /**
   * Be handed who had last modified what the run created, as the removal read
   * it before its first delete, or as an earlier one kept it.
   */
  createdBy(counted: readonly ForgeLastModified[]): void {
    this.ofCreated = counted;
    this.changes?.count(counted, false);
  }

  /** Who had last modified everything the run wrote: read from the org the first time it is asked. */
  counted(): Promise<readonly ForgeLastModified[]> {
    this.all ??= this.readAll();
    return this.all;
  }

  /** `span` with what this removal counted of all the run wrote, for the next one; as it is otherwise. */
  keptIn<T extends ForgeRemovalSpan | undefined>(span: T): T {
    if (!span || !this.made) return span;
    return { ...span, counted: { parts: [this.run.part], lastModified: [...this.made] } };
  }

  /** Whether this removal counted all the run wrote, which the next one needs. */
  get hasCounted(): boolean {
    return this.made !== undefined;
  }

  /**
   * Read whose the last changes of `rows` are, each holding its `Id` and
   * {@link WHO_CHANGED_COLUMNS}. A record told someone's stays theirs, though
   * the removal's own undeletes date it anew since.
   *
   * @param created - Whether the run created them: read then with
   *   {@link LAST_CHANGE_COLUMNS}.
   */
  async judge(
    objectApiName: string,
    rows: ReadonlyArray<Readonly<Record<string, unknown>>>,
    created = false,
  ): Promise<void> {
    const users = new Set(this.run.users.map(keyOf));
    const asked = rows.flatMap((row) => {
      if (typeof row.Id !== 'string' || this.verdicts.has(keyOf(row.Id))) return [];
      const change = this.changeOf(objectApiName, row, created);
      const own = change.modifier === undefined || users.has(keyOf(change.modifier));
      return own && !this.run.paused ? [] : [{ key: keyOf(row.Id), change }];
    });
    if (asked.length === 0) return;
    const wrote = await this.run.wrote();
    const changes = this.telling();
    await changes.learn(asked.map(({ change }) => [change, objectApiName, wrote] as const));
    const theirs = ({ change }: { change: LastChange }): boolean =>
      changes.whose(change, objectApiName, wrote) === 'someone';
    if (!this.toldWhole && this.made === undefined && asked.some(theirs)) {
      changes.count(await this.counted(), true);
    }
    for (const { key, change } of asked) {
      const by = changes.whose(change, objectApiName, wrote);
      if (by === 'someone') this.verdicts.set(key, { by });
      else if (by === 'paused') this.verdicts.set(key, { by: 'hand' });
      else if (by === 'automation') this.verdicts.set(key, { by, userId: change.modifier ?? '' });
    }
  }

  /** Whose the last change of a record {@link judge} read was; nothing for the run's own. */
  whose(id: string): ChangeOfRecord | undefined {
    return this.verdicts.get(keyOf(id));
  }

  /** What the earlier removals counted of the run: of all it wrote, or of what it created alone. */
  private get earlier() {
    const { part, spans } = this.run;
    return spans.flatMap(({ counted }) =>
      counted && [part, createdAlone(part)].some((name) => counted.parts.includes(name))
        ? [counted]
        : [],
    );
  }

  /** Whether an earlier removal counted all the run wrote: what is left of it is not counted again. */
  private get toldWhole(): boolean {
    return this.earlier.some(({ parts }) => parts.includes(this.run.part));
  }

  private telling(): ChangesWhileWriting {
    if (!this.changes) {
      const users = this.run.users.map(keyOf);
      this.changes = new ChangesWhileWriting(
        this.org,
        [
          ...countsTelling(this.earlier, [this.run.part]),
          ...(this.ofCreated ? [{ records: this.ofCreated, whole: false }] : []),
          ...(this.made ? [{ records: this.made, whole: true }] : []),
        ],
        {
          runUser: users[0],
          ...(users.length > 0 ? { runUsers: new Set(users) } : {}),
          read: this.run.writer,
        },
      );
    }
    return this.changes;
  }

  private async readAll(): Promise<readonly ForgeLastModified[]> {
    const wrote = await this.run.wrote();
    const count = new LastModifiedCount();
    for await (const { objectApiName, ids, created: byIt = false } of this.run.over()) {
      count.records(objectApiName, ids.length);
      const columns = byIt ? LAST_CHANGE_COLUMNS : WHO_CHANGED_COLUMNS;
      try {
        for (const row of await readRecordsById(this.org, objectApiName, columns, ids)) {
          count.since(objectApiName, this.changeOf(objectApiName, row, byIt), wrote);
        }
      } catch {
        // Not told who changed them: they count as changed by no one, which
        // makes no user the one who changed nearly everything.
      }
    }
    const alone = createdAlone(this.run.part);
    const created =
      this.ofCreated ??
      this.earlier.find(({ parts }) => parts.includes(alone))?.lastModified ??
      this.run.created.map(({ objectApiName, count: records }) => ({
        objectApiName,
        records,
        by: [],
      }));
    this.made = [...created, ...count.counted];
    return this.made;
  }

  /**
   * The last change of a record. Nothing in the row of one older than the run
   * says how soon after its creation it came.
   */
  private changeOf(
    objectApiName: string,
    row: Readonly<Record<string, unknown>>,
    created: boolean,
  ): LastChange {
    const key = keyOf(String(row.Id));
    const { users, foundBefore } = this.run;
    const { LastModifiedById: by } = row;
    const byTheRun = users.length === 0 || users.some((user) => keyOf(user) === keyOf(String(by)));
    const found =
      this.run.found?.[key] ??
      (byTheRun ? foundBefore?.get(objectApiName)?.get(key)?.at(-1) : undefined);
    const change = lastChangeOf(
      found ? { ...row, LastModifiedDate: found.at, LastModifiedById: found.by } : row,
    );
    if (created) return change;
    const { modifier, modified } = change;
    return { ...(modifier !== undefined ? { modifier } : {}), created: Number.NaN, modified };
  }
}

/** What the removal of a Sync run says of it for {@link changesOfOverwritten}: see `SyncRunKept`. */
export interface OverwritingRun {
  runId: string;
  startedAt: string;
  firstWrittenAt?: string;
  overwritten?: ReadonlyArray<{ readonly objectApiName: string; readonly ids: readonly string[] }>;
  removal?: { removalSpans?: readonly ForgeRemovalSpan[] };
  clock?: readonly ClockReading[];
  realtime?: true;
  pauses?: readonly WritingPause[];
  changedAsItWrote?: readonly string[];
  heldBefore?: HeldStamps;
  changedBefore?: SyncRunKept['changedBefore'];
}

/**
 * What the run found changed of what it wrote over, once it had: a change its
 * first write found is among the values from before, which are given back.
 */
function changedOnceWrittenOver({ heldBefore = {}, changedBefore }: OverwritingRun): ChangesFound {
  return changesBefore(
    (changedBefore ?? []).map((object) => ({
      ...object,
      before: (object.before ?? []).filter(
        ({ id, at }) => !(Date.parse(at) <= Date.parse(heldBefore[keyOf(id)]?.at ?? '')),
      ),
    })),
  );
}

/**
 * When a run wrote, on the org's clock, give or take the leeway: each end of
 * it by the reading the run kept nearest to it (`SyncRunKept.clock`), or, for
 * a run that kept none, by how far that clock stands ahead `now`. Its end is
 * minus infinity when its last write is unknown.
 */
export async function wroteOnOrgClock(
  run: Pick<OverwritingRun, 'startedAt' | 'firstWrittenAt' | 'clock' | 'realtime' | 'pauses'>,
  lastWriteAt: string | undefined,
  now: () => Promise<number>,
): Promise<Wrote> {
  const first = run.firstWrittenAt ?? run.startedAt;
  const last = Date.parse(lastWriteAt ?? '');
  const pauses = run.realtime ? await sessionPauses(run, now) : [];
  return {
    start: Date.parse(first) + (aheadAt(run.clock, first) ?? (await now())) - CLOCK_LEEWAY_MS,
    end: Number.isFinite(last)
      ? last + (aheadAt(run.clock, last) ?? (await now())) + CLOCK_LEEWAY_MS
      : Number.NEGATIVE_INFINITY,
    ...(pauses.length > 0 ? { pauses } : {}),
  };
}

/** The pauses of a session on the org's clock, as {@link wroteOnOrgClock} dates its writes. */
async function sessionPauses(
  { pauses = [], clock }: Pick<OverwritingRun, 'pauses' | 'clock'>,
  now: () => Promise<number>,
): Promise<Stretch[]> {
  if (pauses.length === 0) return [];
  const unread = clock && clock.length > 0 ? 0 : await now();
  return pausesOnOrgClock(pauses, (at) => aheadAt(clock, at) ?? unread, CLOCK_LEEWAY_MS);
}

/**
 * The {@link WrittenOverChanges} of a Sync run, or nothing for one that wrote
 * over no record.
 *
 * @param of - How many records it created per object, whatever its removals
 *   took since; when it last wrote, by this machine's clock; and the user it
 *   wrote as, when its file keeps one.
 */
export function changesOfOverwritten(
  org: Pick<RemovalOrg, 'query' | 'serverTime'> & Partial<Pick<RemovalOrg, 'userId'>>,
  run: OverwritingRun,
  of: {
    created: WrittenOverRun['created'];
    lastWriteAt: string | undefined;
    runUserId?: string;
  },
): WrittenOverChanges | undefined {
  const overwritten = (run.overwritten ?? []).filter(({ ids }) => ids.length > 0);
  if (overwritten.length === 0) return undefined;
  return new WrittenOverChanges(org, {
    part: run.runId,
    created: of.created,
    over: async function* () {
      yield* overwritten;
    },
    wrote: async () => {
      let ahead: Promise<number> | undefined;
      return wroteOnOrgClock(run, of.lastWriteAt, () => (ahead ??= orgAheadOf(org)));
    },
    paused: run.realtime === true && (run.pauses ?? []).length > 0,
    users: of.runUserId ? [of.runUserId] : [],
    writer: writerOnce(org),
    spans: run.removal?.removalSpans ?? [],
    ...(run.changedAsItWrote ? { changedAsItWrote: run.changedAsItWrote } : {}),
    foundBefore: changedOnceWrittenOver(run),
  });
}

/** An earlier run of the target, whose records a later one found: see {@link changedAsEarlierRunWrote}. */
export type RunWrittenOver = Pick<
  SyncRunKept,
  'runId' | 'runUserId' | 'created' | 'overwritten' | 'removal'
>;

/**
 * Whose the last change of each record of an earlier run was, as that run
 * still wrote, by what a later run found of them before it wrote over them:
 * a colleague's change made then went unsaid once the later run was taken
 * back, which gave it back dated as the removal's own, and the removal of the
 * earlier run deleted it, or wrote over it.
 *
 * Nothing is asked of the org unless someone else than the run's user shows.
 * What is then counted of all the run wrote is for that run's own removals,
 * which find in the org the dates of the later one's (`keptIn`).
 *
 * @param wrote - When the earlier run wrote, on the org's clock.
 * @param writer - Who it is taken to have written as when it kept no user.
 * @returns Nothing when nobody else changed a record as it wrote.
 */
export async function changedAsEarlierRunWrote(
  org: Pick<RemovalOrg, 'query'>,
  run: RunWrittenOver,
  found: HeldStamps,
  wrote: Wrote,
  writer: () => Promise<string | undefined>,
): Promise<WrittenOverChanges | undefined> {
  const records: Array<{ objectApiName: string; ids: readonly string[]; created?: true }> = [
    ...run.created.map((object) => ({ ...object, created: true as const })),
    ...(run.overwritten ?? []),
  ];
  const user = run.runUserId ? keyOf(run.runUserId) : await writer();
  const byAnother = (id: string): boolean => {
    const { at, by } = found[keyOf(id)] ?? {};
    const modified = Date.parse(at ?? '');
    return (
      by !== undefined && keyOf(by) !== user && modified >= wrote.start && modified <= wrote.end
    );
  };
  let changes: WrittenOverChanges | undefined;
  for (const { objectApiName, ids, created } of records) {
    const theirs = ids.filter(byAnother);
    if (theirs.length === 0) continue;
    changes ??= new WrittenOverChanges(org, {
      part: run.runId,
      created: [],
      over: async function* () {
        yield* records;
      },
      wrote: async () => wrote,
      users: run.runUserId ? [run.runUserId] : [],
      writer,
      spans: run.removal?.removalSpans ?? [],
      found,
    });
    // When a record was created, the org alone says: unread, its change is
    // taken for one that did not come right after.
    const rows = created
      ? await readRecordsById(org, objectApiName, LAST_CHANGE_COLUMNS, theirs).catch(() => [])
      : [];
    const read = new Map(rows.map((row) => [keyOf(String(row.Id)), row]));
    await changes.judge(
      objectApiName,
      theirs.map((id) => read.get(keyOf(id)) ?? { Id: id }),
      created,
    );
  }
  return changes;
}
