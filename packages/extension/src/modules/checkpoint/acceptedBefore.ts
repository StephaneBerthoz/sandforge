/**
 * What a rewind that stopped part way was accepted when it began, kept beside
 * its journal, so the rewind that takes it up does not ask it again.
 *
 * An opportunity purged from the recycle bin is made again, and Salesforce
 * writes the contact role of the contact it is made with in the same save.
 * Stopped there, the rewind met that role, taken up, as a record created since
 * the checkpoint that Undo couldn't bring back: it asked for an acceptance its
 * own work called for, and for every other one again, the new Ids first.
 *
 * What is kept is what was accepted, not that something was: the records
 * themselves, by Id, the flows and rules that run, those that send emails, the
 * date of the list of maskings or erasures. Taken up, a rewind holds an
 * acceptance only while all it is asked about is among what was kept. A record
 * someone purged since, a role someone gave the opportunity since, a flow
 * activated since: each is asked about, as nobody accepted it. A record of the
 * rewind's own making is the one exception ({@link writtenWithRemade}).
 *
 * The file goes with the journal: a rewind that went through, or was undone,
 * leaves the next one nothing (`takenUpNext`).
 */

import { appendFile, open, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import * as z from 'zod';
import {
  blindedBy,
  firedOnRemovalStepsOf,
  type ForgeRemovalSteps,
  type ForgeTargetAutomation,
  type MutePlan,
  type OrgCheckpoint,
  type RewindDiff,
  type RewindQuestion,
} from '@sandforge/shared';
import { orgDateTime } from '../sync/SyncDelta.js';
import type { OrgRow } from './compositeQueries.js';
import type { ChangedSince, DataChangeMark } from './dataChangeMarks.js';
import {
  CHECKPOINT_FILE_MODE,
  rewindDirOf,
  type CheckpointFolder,
  type OrgCheckpointStore,
} from './OrgCheckpointStore.js';
import { liveSpoolOf, spooledRows } from './orgStreams.js';
import { actSendersOf } from './rewindEmails.js';
import { classFileOf } from './rewindDiff.js';
import { otherRewindOf, takenUpNext } from './rewindJournal.js';
import { rewindPlan, type RewindPlan, type RewindPlanInput } from './rewindPlan.js';
import { unseenOfPlan } from './rewindRefusals.js';
import { erasedAccepted, maskedAfterList, type SinceAccepted } from './sinceAccepted.js';
import { Recreated } from './snapshotIndex.js';
import { RecordKeySet } from './spooledRunRecords.js';

/** The file of a rewind's folder that keeps what it was accepted, a line a question and a thousand records. */
export const ACCEPTED_FILE = 'accepted.ndjson';

/** The records a line of the file names, at most. */
const IDS_PER_ACCEPTED_LINE = 1_000;

/**
 * How many milliseconds after the record it is written with Salesforce's own
 * may be dated: one save, seen to span the turn of a second
 * (`madeWithItsOpportunity`). The same for a record nobody changed since.
 */
const SAVE_SPAN_MS = 1_000;

const QUESTIONS = [
  'noUndo',
  'recreate',
  'unseen',
  'automation',
  'emails',
  'unmask',
  'erased',
] as const satisfies readonly RewindQuestion[];

const acceptedLineSchema = z.object({
  question: z.enum(QUESTIONS),
  /** The records it was accepted for. */
  ids: z.array(z.string()).optional(),
  /** What else it was accepted for: what runs, what sends, what goes along unseen. */
  names: z.array(z.string()).optional(),
  /** When the last masking, or erasure, of the list accepted ended. */
  at: z.string().optional(),
});

/** What one question was accepted for, or is asked about now. */
interface Scope {
  ids?: () => AsyncIterable<string>;
  names?: readonly string[];
}

/** What the file keeps of one question. */
class Kept {
  readonly ids = new RecordKeySet();
  readonly names = new Set<string>();
  at?: string;
}

/** What a rewind may do beyond what it does unasked, as its request says. */
export type RewindAccepts = SinceAccepted & {
  acceptNoUndo?: boolean;
  acceptRecreate?: boolean;
  acceptUnseen?: boolean;
  acceptAutomation?: boolean;
  acceptEmails?: boolean;
};

/** What a rewind's writes run, as its gate asks about it. */
export interface RunsAsked {
  automation: ForgeTargetAutomation;
  steps: ForgeRemovalSteps;
  /** Why the emails of what runs were not all counted, when they were not. */
  uncounted?: string;
}

/** The first pass a rewind asks about, and what of its deletions its user cannot see. */
interface PlanAsked {
  plan: RewindPlan;
  diff: Pick<RewindDiff, 'unseen'>;
}

/** The rows of a file of a read, or none when it holds none. */
async function* rowsOf(file: string): AsyncGenerator<OrgRow> {
  try {
    for await (const row of spooledRows(file)) yield row;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** Every Id `lists` give. */
async function* each(lists: AsyncIterable<readonly string[]>): AsyncGenerator<string> {
  for await (const list of lists) yield* list;
}

/**
 * The records `plan` deletes that Undo couldn't bring back: those deleted
 * before a record they point at by name, and every record of an object
 * Salesforce undeletes only with its parent.
 */
async function* noUndoOf(plan: RewindPlan): AsyncGenerator<string> {
  for (const { objectApiName, count } of plan.undoCannot) {
    const before = plan.beforeParent.find((entry) => entry.objectApiName === objectApiName);
    if (before?.count === count) {
      for await (const row of rowsOf(before.file)) yield String(row.Id);
    } else yield* each(plan.deletes.pages(objectApiName));
  }
}

/** Every Id a spool holds. */
async function* idsOf(spool: RewindPlan['recreate']): AsyncGenerator<string> {
  for (const { objectApiName } of spool.objects) yield* each(spool.pages(objectApiName));
}

/**
 * The records a new Id was accepted for by the plan it was accepted on: those
 * it makes again, and those it brings back, which are made again where the org
 * answers that the recycle bin no longer holds them.
 */
async function* mayBeRemade(plan: RewindPlan): AsyncGenerator<string> {
  yield* idsOf(plan.recreate);
  yield* idsOf(plan.bringBack);
  for (const { objectApiName } of plan.objects) {
    for await (const row of rowsOf(classFileOf(plan.dir, objectApiName, 'withParent'))) {
      yield String(row.Id);
    }
  }
}

/** The records `plan` deletes of the objects whose deletion takes along what the user cannot see. */
async function* unseenIdsOf({ plan, diff }: PlanAsked): AsyncGenerator<string> {
  for (const { objectApiName } of unseenOfPlan(diff, plan)) {
    yield* each(plan.deletes.pages(objectApiName));
    const along = plan.along.find((entry) => entry.objectApiName === objectApiName);
    if (along) for await (const row of rowsOf(along.file)) yield String(row.Id);
  }
}

/** What each question about a first pass asks about; none for one it does not ask. */
function scopesOfPlan(asked: PlanAsked): Map<RewindQuestion, Scope> {
  const { plan, diff } = asked;
  const unseen = unseenOfPlan(diff, plan);
  const scopes = new Map<RewindQuestion, Scope>();
  if (plan.undoCannot.length > 0) scopes.set('noUndo', { ids: () => noUndoOf(plan) });
  if (plan.recreate.objects.length > 0) scopes.set('recreate', { ids: () => idsOf(plan.recreate) });
  if (unseen.length > 0) {
    scopes.set('unseen', {
      ids: () => unseenIdsOf(asked),
      names: unseen.flatMap(({ objectApiName, children }) =>
        children.map((child) => `${objectApiName}>${child}`),
      ),
    });
  }
  return scopes;
}

/** What the question about the org's automation asks about: what fires, and what could not be read. */
function scopeOfRuns({ automation, steps, uncounted }: RunsAsked): Scope | undefined {
  const names = firedOnRemovalStepsOf(automation, steps).map(
    ({ step, objectApiName, kind, name }) => [step, objectApiName, kind, name].join('|'),
  );
  if (blindedBy(automation.unread)) {
    for (const { part } of automation.unread) names.push(`unread|${part}`);
  }
  if (uncounted !== undefined) names.push('uncounted');
  return names.length > 0 ? { names } : undefined;
}

/** What the question about the emails asks about: what sends them, and that not all of it was listed. */
function scopeOfSenders(
  automation: ForgeTargetAutomation,
  steps: ForgeRemovalSteps,
  plan?: MutePlan,
): Scope | undefined {
  const { senders, sendersUnread } = actSendersOf({
    automation,
    steps,
    ...(plan ? { plan } : {}),
  });
  const names = senders.map(({ objectApiName, kind, name }) =>
    [objectApiName, kind, name].join('|'),
  );
  if (sendersUnread !== undefined) names.push('unread');
  return names.length > 0 ? { names } : undefined;
}

/** What the plan of a preview is made from: `planSelection`'s own. */
export type PreviewAsked = Pick<
  RewindPlanInput,
  'checkpoint' | 'readAt' | 'acceptOutside' | 'objects' | 'heldRows' | 'signal'
> & {
  /** The preview's folder, and what it read of its deletions. */
  previewDir: string;
  diff: Pick<RewindDiff, 'unseen'>;
  /** What the rewind would run, when it was read, once its mute holds; and whether its emails are asked about. */
  runs?: RunsAsked & { asksEmails: boolean };
};

/** What a rewind stopped part way was accepted: see the module's comment. */
export class AcceptedBefore {
  /** What this rewind asks that was not answered before, for {@link keep}. */
  private readonly asked = new Map<RewindQuestion, Scope>();
  /** Whether new Ids are accepted from before alone: for the records they were accepted for. */
  private remakesKept = false;
  private readonly since: { unmask?: string; erased?: string } = {};
  /** Of the maskings and the erasures since, those answered before: see {@link withSince}. */
  private readonly sinceAnswered: Array<'unmask' | 'erased'> = [];

  private constructor(
    private readonly folder: CheckpointFolder,
    private readonly objects: ReadonlyArray<{ readonly objectApiName: string }>,
    /** Whether the rewind takes up one stopped part way: another holds no acceptance but its own. */
    private readonly takesUp: boolean,
    private readonly kept: ReadonlyMap<RewindQuestion, Kept>,
  ) {}

  /**
   * What the rewind of `checkpoint` stopped part way was accepted, for its
   * next one, which takes it up; nothing when it starts one of its own.
   *
   * A file that cannot be read answers nothing: every question is asked.
   */
  static async of(
    store: Pick<OrgCheckpointStore, 'checkpointsOf'>,
    folder: CheckpointFolder,
    checkpoint: Pick<OrgCheckpoint, 'lastRewind' | 'objects'>,
  ): Promise<AcceptedBefore> {
    const { lastRewind, objects } = checkpoint;
    const none = new AcceptedBefore(folder, objects, false, new Map());
    if (lastRewind === undefined || lastRewind.endedAt !== undefined) return none;
    const other = await otherRewindOf(store, folder.organizationId, folder.checkpointId);
    if (!takenUpNext(lastRewind, other)) return none;
    const kept = new Map<RewindQuestion, Kept>();
    try {
      const file = join(rewindDirOf(folder, lastRewind.rewindId), ACCEPTED_FILE);
      for await (const row of rowsOf(file)) {
        const { question, ids = [], names = [], at } = acceptedLineSchema.parse(row);
        const held = kept.get(question) ?? new Kept();
        kept.set(question, held);
        for (const id of ids) held.ids.add(id);
        for (const name of names) held.names.add(name);
        if (at !== undefined) held.at = at;
      }
    } catch {
      return new AcceptedBefore(folder, objects, true, new Map());
    }
    return new AcceptedBefore(folder, objects, true, kept);
  }

  /**
   * `request` with the maskings and the erasures it was accepted to go past
   * when it began: every one there is now ended by the list read then. One
   * that says it does not give the masked fields back holds to that.
   */
  withSince<T extends SinceAccepted>(
    request: T,
    marks: readonly DataChangeMark[],
    changed: ChangedSince,
    checkpoint: Parameters<typeof maskedAfterList>[1],
  ): T {
    const given: SinceAccepted = {};
    const unmask = this.kept.get('unmask')?.at;
    if (request.acceptUnmask === undefined && unmask !== undefined && changed.maskedSince) {
      const listed = { acceptUnmask: true, maskedShownAt: unmask };
      if (maskedAfterList(marks, checkpoint, listed) === undefined) {
        Object.assign(given, listed);
        this.sinceAnswered.push('unmask');
      }
    }
    const erased = this.kept.get('erased')?.at;
    if (request.acceptErased !== true && erased !== undefined && changed.erasedSince) {
      const listed = { acceptErased: true, erasedShownAt: erased };
      if (erasedAccepted(listed, changed.erasedSince)) {
        Object.assign(given, listed);
        this.sinceAnswered.push('erased');
      }
    }
    const told = { ...request, ...given };
    if (told.acceptUnmask === true && changed.maskedSince) {
      this.since.unmask = told.maskedShownAt ?? changed.maskedSince.at;
    }
    if (told.acceptErased === true && changed.erasedSince) {
      this.since.erased = told.erasedShownAt ?? changed.erasedSince.at;
    }
    return told;
  }

  /**
   * The first pass of a rewind, made by `make` with what `request` accepts;
   * and made again, taken up, when that pass leaves something for want of an
   * acceptance, with those it holds from when it began. `unseen` is among them.
   */
  async withPlan<T extends { plan: RewindPlan }>(
    request: RewindAccepts,
    read: { diff: Pick<RewindDiff, 'unseen'>; dir: string },
    make: (accepts: RewindAccepts) => Promise<T>,
  ): Promise<{ made: T; accepts: RewindAccepts }> {
    let made = await make({});
    let accepts: RewindAccepts = {};
    if (this.takesUp) {
      const waits = new Set(made.plan.left.map(({ reason }) => reason));
      const wanted: Pick<RewindAccepts, 'acceptNoUndo' | 'acceptRecreate'> = {
        ...(request.acceptNoUndo !== true &&
        (waits.has('noUndoNotAccepted') || waits.has('beforeParentNotAccepted'))
          ? { acceptNoUndo: true }
          : {}),
        ...(request.acceptRecreate !== true && waits.has('recreateNotAccepted')
          ? { acceptRecreate: true }
          : {}),
      };
      if (Object.keys(wanted).length > 0) {
        const all = await make(wanted);
        const scopes = scopesOfPlan({ plan: all.plan, diff: read.diff });
        const noUndo = await this.covers('noUndo', scopes.get('noUndo'), read.dir);
        const recreate = await this.covers('recreate', scopes.get('recreate'), read.dir);
        accepts = {
          ...(wanted.acceptNoUndo && noUndo ? { acceptNoUndo: true } : {}),
          ...(wanted.acceptRecreate && recreate ? { acceptRecreate: true } : {}),
        };
        if (Object.keys(accepts).length === Object.keys(wanted).length) made = all;
        else if (Object.keys(accepts).length > 0) made = await make(accepts);
      }
      // None to make again as the org reads: one the undelete answers is no
      // longer in the recycle bin may still be.
      if (
        request.acceptRecreate !== true &&
        !waits.has('recreateNotAccepted') &&
        this.kept.has('recreate')
      ) {
        accepts.acceptRecreate = true;
      }
      this.remakesKept = accepts.acceptRecreate === true;
    }
    const { plan } = made;
    const scopes = scopesOfPlan({ plan, diff: read.diff });
    if (request.acceptUnseen !== true && (await this.covers('unseen', scopes.get('unseen')))) {
      accepts.acceptUnseen = true;
    }
    const noUndo = scopes.get('noUndo');
    if (noUndo && !accepts.acceptNoUndo) this.asked.set('noUndo', noUndo);
    const unseen = scopes.get('unseen');
    if (unseen && !accepts.acceptUnseen) this.asked.set('unseen', unseen);
    if (!accepts.acceptRecreate) this.asked.set('recreate', { ids: () => mayBeRemade(plan) });
    return { made, accepts };
  }

  /**
   * Whether `ids`, which the org answers are no longer in the recycle bin,
   * may be made again: any, once this rewind was accepted new Ids; those it
   * was accepted for when the rewind it takes up began, on that word alone.
   */
  remakes(ids: readonly string[]): boolean {
    const kept = this.kept.get('recreate');
    return !this.remakesKept || ids.every((id) => kept?.ids.has(id) === true);
  }

  /** Whether what runs was accepted, now or when the rewind began. */
  async acceptsRuns(accepted: boolean, runs: RunsAsked): Promise<boolean> {
    const scope = scopeOfRuns(runs);
    if (scope && accepted) this.asked.set('automation', scope);
    return accepted || this.covers('automation', scope);
  }

  /** Whether the emails of what still runs once `plan` mutes were accepted, now or when the rewind began. */
  async acceptsEmails(
    accepted: boolean,
    automation: ForgeTargetAutomation | undefined,
    steps: ForgeRemovalSteps,
    plan: MutePlan | undefined,
  ): Promise<boolean> {
    const scope = automation ? scopeOfSenders(automation, steps, plan) : undefined;
    if (scope && accepted) this.asked.set('emails', scope);
    return accepted || this.covers('emails', scope);
  }

  /**
   * The questions of a preview that were answered when the rewind it would
   * take up began: the same the rewind holds, each for all the preview says.
   */
  async ofPreview(input: PreviewAsked): Promise<RewindQuestion[]> {
    if (!this.takesUp) return [];
    const { previewDir, diff, runs, ...given } = input;
    const dir = join(previewDir, `accepted-${randomBytes(4).toString('hex')}`);
    const found: RewindQuestion[] = [];
    try {
      const plan = await rewindPlan({
        ...given,
        pass: 1,
        confirmedDir: previewDir,
        freshDir: previewDir,
        ownWriters: [],
        acceptNoUndo: true,
        acceptRecreate: true,
        dir,
      });
      const scopes = scopesOfPlan({ plan, diff });
      if (runs) {
        const ran = scopeOfRuns(runs);
        if (ran) scopes.set('automation', ran);
        const sent = scopeOfSenders(runs.automation, runs.steps);
        if (sent && runs.asksEmails) scopes.set('emails', sent);
      }
      for (const question of QUESTIONS) {
        if (await this.covers(question, scopes.get(question), previewDir)) found.push(question);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    return [...found, ...this.sinceAnswered];
  }

  /**
   * Whether all of `scope` is among what `question` was accepted for, or, of
   * the records Undo couldn't bring back, of the rewind's own making as the
   * read in `dir` finds them. Nothing asked is nothing accepted.
   */
  private async covers(
    question: RewindQuestion,
    scope: Scope | undefined,
    dir?: string,
  ): Promise<boolean> {
    if (!this.takesUp || scope === undefined) return false;
    const kept = this.kept.get(question);
    if (scope.names?.some((name) => kept?.names.has(name) !== true)) return false;
    const other = new RecordKeySet();
    for await (const id of scope.ids?.() ?? []) {
      if (kept?.ids.has(id) === true) continue;
      if (question !== 'noUndo' || dir === undefined) return false;
      other.add(id);
    }
    if (other.size === 0) return true;
    return dir !== undefined && this.writtenWithRemade(other, dir);
  }

  /**
   * Whether every record of `ids` was written with a record the rewind made
   * again, in its save: the role of the contact an opportunity is made with, a
   * contact's relation to its own account, or what the org's automation made
   * as that record went in. Nobody can have made one so: no one held the Id of
   * the record it hangs from yet. Undo takes it along with that record; the
   * rewind that stopped would have, had it gone on.
   *
   * One changed since it was made is someone's work by now.
   */
  private async writtenWithRemade(ids: RecordKeySet, dir: string): Promise<boolean> {
    const remade = await Recreated.read(this.folder);
    if (remade.empty) return false;
    /** By the key of a record made again, when each record that hangs from it was made. */
    const under = new Map<string, Array<{ id: string; at: number }>>();
    const at = (value: unknown): number => Date.parse(orgDateTime(value) ?? '');
    for (const { objectApiName } of this.objects) {
      for await (const row of rowsOf(liveSpoolOf(dir, objectApiName))) {
        if (typeof row.Id !== 'string' || !ids.has(row.Id)) continue;
        const made = at(row.CreatedDate);
        if (!(at(row.LastModifiedDate) - made <= SAVE_SPAN_MS)) return false;
        for (const [field, value] of Object.entries(row)) {
          if (field === 'Id' || typeof value !== 'string') continue;
          const parent = value.slice(0, 15);
          if (remade.originalOf(parent) === undefined) continue;
          under.set(parent, [...(under.get(parent) ?? []), { id: row.Id, at: made }]);
        }
      }
    }
    const told = new RecordKeySet();
    for (const { objectApiName } of this.objects) {
      for await (const row of rowsOf(liveSpoolOf(dir, objectApiName))) {
        if (typeof row.Id !== 'string') continue;
        for (const child of under.get(row.Id.slice(0, 15)) ?? []) {
          const after = child.at - at(row.CreatedDate);
          if (after >= 0 && after <= SAVE_SPAN_MS) told.add(child.id);
        }
      }
    }
    return told.size === ids.size;
  }

  /**
   * Keep in the folder of the rewind `rewindId` what `request` accepted of
   * what it was asked, before its first write. A rewind taken up adds to what
   * is kept there what it was asked beyond it: accepted then, or since, it is
   * accepted for that rewind.
   */
  async keep(rewindId: string, request: RewindAccepts): Promise<void> {
    const accepted: Readonly<Record<RewindQuestion, boolean>> = {
      noUndo: request.acceptNoUndo === true,
      recreate: request.acceptRecreate === true,
      unseen: request.acceptUnseen === true,
      automation: request.acceptAutomation === true,
      emails: request.acceptEmails === true,
      unmask: this.since.unmask !== undefined,
      erased: this.since.erased !== undefined,
    };
    const file = join(rewindDirOf(this.folder, rewindId), ACCEPTED_FILE);
    const write = async (line: z.infer<typeof acceptedLineSchema>): Promise<void> =>
      appendFile(file, `${JSON.stringify(line)}\n`, { mode: CHECKPOINT_FILE_MODE });
    let written = false;
    for (const question of QUESTIONS) {
      if (!accepted[question]) continue;
      const at = question === 'unmask' || question === 'erased' ? this.since[question] : undefined;
      const { ids, names } = this.asked.get(question) ?? {};
      if (at === undefined && ids === undefined && names === undefined) continue;
      written = true;
      await write({
        question,
        ...(names ? { names: [...names] } : {}),
        ...(at !== undefined ? { at } : {}),
      });
      let line: string[] = [];
      for await (const id of ids?.() ?? []) {
        if (line.push(id) < IDS_PER_ACCEPTED_LINE) continue;
        await write({ question, ids: line });
        line = [];
      }
      if (line.length > 0) await write({ question, ids: line });
    }
    if (!written) return;
    const handle = await open(file, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}
