/**
 * What a run does of the field history and of the feed posts of what it
 * masked, once it wrote: deletes them as it goes, when asked, or counts the
 * posts left (`maskingHistory.ts` says what each keeps, before the write).
 *
 * Counts, object and field names only: never a value a line or a post holds.
 */

import type { MaskingHistoryRun, MaskingHistoryRunObject, PostMadeFor } from '@sandforge/shared';
import { historyHoldsValues } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import type { PostsMade } from '../../core/connection/postsMade.js';
import {
  countTrackedPosts,
  deleteTrackedPosts,
  FEED_DELETE_RIGHT,
  type TrackedPost,
} from './maskingFeed.js';
import {
  ARCHIVE_NOT_READ,
  FEED_SETUP_WAY,
  HISTORY_COUNT_RECORDS,
  postNamesOf,
  purgeHistoryLines,
  type HistoryOfObject,
  type HistoryOrg,
} from './maskingHistory.js';
import { MAX_HISTORY_PENDING } from './MaskingCheckpointStore.js';
import { isRecordId, RECORDS_PER_CALL } from './RecordRemoval.js';

/** One history object, or one feed, a run deletes from or counts. */
interface Work {
  of: HistoryOfObject;
  /** Whether its posts are counted alone: the run deletes none, or the user may not delete them. */
  counts: boolean;
  /** The records handed over and not gone through yet. */
  waiting: string[];
  /** The records gone through whose lines or posts the org would not read, and why. */
  unread: string[];
  why: string[];
  /** Whether the lines or posts of one record at least were read. */
  read: boolean;
  /**
   * Whether the run stopped before the posts of those waiting were counted, or
   * before those the org would not read were tried once more.
   */
  stopped: boolean;
  /** Records past the bound of a count, not gone through. */
  past: boolean;
  /** The most requests two hundred records took: their lines read, one delete, a count. */
  perCall: number;
  done: {
    deleted: number;
    refused: number;
    left: number;
    commented: number;
    commentsDeleted: number;
    /** Of those left, the ones the run made, and why. */
    made: number;
    madeBecause: PostMadeFor[];
    fields: string[];
    errors: string[];
  };
}

/** What a run is asked of the history and the feed of what it masks. */
export interface HistoryAsked {
  /** Delete them. When not, the posts of the feed are counted as the run ends. */
  deletes: boolean;
  /** Delete the posts people commented on too, their comments with them. */
  commentedPosts?: boolean;
  /** The records whose update made a post: those counted as the run ends are told from the others. */
  made?: Pick<PostsMade, 'of'>;
}

/** What a checkpoint keeps of the history a run has still to delete. */
export interface HistoryKept {
  purge: true;
  pending: Array<{ objectApiName: string; ids: string[] }>;
  commentedPosts?: true;
  /** Set when the run went through all it masked: what is left, the org would not read. */
  wentThrough?: true;
}

/**
 * What a run does of the history and the feed of what it masks: deletes them
 * where it was asked to, or resumes a run that was; else counts the posts
 * left, where the org follows an object it writes. Undefined when it has
 * nothing to do of them.
 *
 * @param of - What `readMaskingHistory` found: only the feeds, of a run that
 *   deletes nothing.
 */
export function historyPurgeOf(
  org: HistoryOrg,
  of: readonly HistoryOfObject[],
  asked: HistoryAsked & { resumed?: HistoryKept },
): HistoryPurge | undefined {
  const { deletes, made, resumed } = asked;
  if (!deletes && of.length === 0) return undefined;
  // A field tracked without its value leaves no line to delete. A feed that held
  // no post before the run may hold those the run makes.
  const holding = of.filter((o) => o.feed === true || historyHoldsValues(o));
  const purge = new HistoryPurge(org, holding, {
    ...{ deletes, made },
    commentedPosts: deletes && (asked.commentedPosts === true || resumed?.commentedPosts === true),
  });
  for (const left of resumed?.pending ?? []) purge.add(left.objectApiName, left.ids);
  return purge;
}

/**
 * The deletes of field history and feed posts a run makes as it goes: the
 * records it masked are handed over as each write is answered, and their
 * lines and posts deleted once the write is over (`flush`). What a stop left
 * undeleted, and what the org would not read, is kept (`pending`), for a
 * resume.
 *
 * Of a run not asked to delete them, it counts at the end the posts of the
 * feed that hold a value of what the run masked, for the first records it
 * masked; and says which the run made, of the records it could not write with
 * no post (`HistoryAsked.made`). So it does, in a run that deletes, of a feed
 * whose posts the user may not delete: it held none before, or the run was
 * refused.
 */
export class HistoryPurge {
  private readonly work: Work[];
  /** Whether every object was flushed as the run ended, no stop coming before its end. */
  private wentThrough = false;

  /**
   * @param org - The org.
   * @param of - The histories and feeds of the objects the run writes, as
   *   `readMaskingHistory` found them: each history deletable, when it deletes.
   */
  constructor(
    private readonly org: HistoryOrg,
    of: readonly HistoryOfObject[],
    private readonly asked: HistoryAsked = { deletes: true },
  ) {
    this.work = of
      .filter((o) => asked.deletes || o.feed === true)
      .map((o) => ({
        ...{ of: o, waiting: [], unread: [], why: [] },
        ...{ read: false, stopped: false, past: false, perCall: 0 },
        counts: !asked.deletes || (o.feed === true && !o.deletable),
        done: {
          ...{ deleted: 0, refused: 0, left: 0, commented: 0, commentsDeleted: 0, made: 0 },
          ...{ madeBecause: [], fields: [], errors: [] },
        },
      }));
  }

  /** Whether the run deletes the history of what it masks. */
  get deletes(): boolean {
    return this.asked.deletes;
  }

  private workOf(objectApiName: string): Work[] {
    const name = objectApiName.toLowerCase();
    return this.work.filter((w) => w.of.objectApiName.toLowerCase() === name);
  }

  /** Whether the run deletes the history of this object, or counts its posts. */
  covers(objectApiName: string): boolean {
    return this.workOf(objectApiName).length > 0;
  }

  /** Records of an object the run masked: what holds their values is deleted at the next `flush`. */
  add(objectApiName: string, ids: readonly string[]): void {
    for (const work of this.workOf(objectApiName)) {
      const held = new Set(work.waiting);
      for (const id of ids) {
        if (!isRecordId(id) || held.has(id)) continue;
        if (work.counts && held.size >= HISTORY_COUNT_RECORDS) {
          work.past = true;
          break;
        }
        held.add(id);
        work.waiting.push(id);
      }
    }
  }

  /**
   * Delete what holds the values of the records of an object handed over so
   * far. A stop keeps the records it did not reach for the next flush, or for
   * a resume. What is only counted is at the end of the run.
   */
  async flush(objectApiName: string, stop: () => boolean = () => false): Promise<void> {
    for (const work of this.workOf(objectApiName)) {
      if (!work.counts && work.waiting.length > 0) await this.deleteFor(work, stop);
    }
  }

  /**
   * Flush every object, what the org would not read once more; and count the
   * posts left of the feeds it deletes nothing from.
   */
  async flushAll(stop: () => boolean = () => false): Promise<void> {
    for (const work of this.work) {
      if (work.waiting.length > 0) {
        if (work.counts) await this.countFor(work, stop);
        else await this.deleteFor(work, stop);
      }
      if (work.counts || work.unread.length === 0) continue;
      if (stop()) work.stopped = true;
      else await this.readAgain(work, stop);
    }
    this.wentThrough = !this.cutShort;
  }

  /**
   * Go once more, as the run ends, through the records the org would not read
   * the first time: by two hundred, until some are refused again, as what
   * refuses them then lasts.
   */
  private async readAgain(work: Work, stop: () => boolean): Promise<void> {
    const { why } = work;
    let again = work.unread;
    if (again.length === 0) return;
    Object.assign(work, { unread: [], why: [] });
    while (again.length > 0 && work.unread.length + work.waiting.length === 0) {
      work.waiting = again.slice(0, RECORDS_PER_CALL);
      again = again.slice(RECORDS_PER_CALL);
      await this.deleteFor(work, stop);
    }
    if (again.length === 0) return;
    work.unread = [...work.unread, ...again];
    noteOnce(work.why, why);
  }

  private async deleteFor(work: Work, stop: () => boolean): Promise<void> {
    const { of, waiting, done } = work;
    const posts = of.feed
      ? await deleteTrackedPosts(this.org, of, waiting, {
          commented: this.asked.commentedPosts === true,
          stop,
        })
      : undefined;
    const purged = posts ?? (await purgeHistoryLines(this.org, of, waiting, stop));
    const { notReached, unread } = purged;
    if (notReached.length + unread.ids.length < waiting.length) work.read = true;
    work.waiting = notReached;
    work.unread = [...work.unread, ...unread.ids];
    noteOnce(work.why, unread.why);
    work.perCall = Math.max(work.perCall, purged.mostPerCall);
    done.deleted += purged.deleted;
    done.refused += purged.refused;
    done.left += purged.left;
    if (posts) {
      done.commented += posts.commented;
      done.commentsDeleted += posts.commentsDeleted;
      noteOnce(done.fields, posts.fields);
    }
    noteOnce(done.errors, purged.errors);
  }

  /**
   * What tells the posts the run made among those counted: a post on a record
   * it saved through REST, that says a field it sent, as many a record as it
   * saved it so.
   */
  private async madeAmong(
    of: HistoryOfObject,
    done: Work['done'],
  ): Promise<(posts: readonly TrackedPost[]) => void> {
    const saved = this.asked.made?.of(of.objectApiName);
    if (saved === undefined || saved.size === 0) return () => {};
    // The run wrote the object by this describe: it is not asked again.
    const described = await this.org.describe(of.objectApiName).catch(() => undefined);
    const told = new Map<string, number>();
    const namesBy = new Map<string, ReadonlySet<string>>();
    /** The names the posts say the fields sent of a record under: one reading for those sent alike. */
    const namesOf = (fields: ReadonlySet<string>): ReadonlySet<string> => {
      const sent = [...fields].sort();
      const names = namesBy.get(sent.join()) ?? postNamesOf(of.objectApiName, sent, described);
      namesBy.set(sent.join(), names);
      return names;
    };
    return (posts) => {
      for (const { record = '', fields } of posts) {
        const by = saved.get(record);
        const count = told.get(record) ?? 0;
        if (by === undefined || count >= by.saves) continue;
        const names = namesOf(by.fields);
        if (!fields.some((field) => names.has(field.toLowerCase()))) continue;
        told.set(record, count + 1);
        done.made++;
        noteOnce(done.madeBecause, [...by.why]);
      }
    };
  }

  private async countFor(work: Work, stop: () => boolean): Promise<void> {
    const { of, done } = work;
    const tell = await this.madeAmong(of, done);
    while (work.waiting.length > 0) {
      if (stop()) {
        work.stopped = true;
        return;
      }
      const ids = work.waiting.slice(0, RECORDS_PER_CALL);
      work.waiting = work.waiting.slice(RECORDS_PER_CALL);
      try {
        const counted = await countTrackedPosts(this.org, of, ids, tell);
        work.read = true;
        done.left += counted.rows;
        done.commented += counted.commented;
        noteOnce(done.fields, counted.fields);
      } catch (err: unknown) {
        work.unread = ids;
        noteOnce(done.errors, [`its posts were not counted: ${extractErrorMessage(err)}`]);
        return;
      }
    }
  }

  /**
   * The records whose lines or posts were not deleted yet, or could not be
   * read, per object: what a resume deletes. As many of an object as a
   * checkpoint keeps, {@link MAX_HISTORY_PENDING}.
   */
  pending(): Array<{ objectApiName: string; ids: string[] }> {
    const pending = new Map<string, Set<string>>();
    for (const { of, counts, unread, waiting } of this.work) {
      if (counts || unread.length + waiting.length === 0) continue;
      const ids = pending.get(of.objectApiName) ?? new Set<string>();
      for (const id of unread) ids.add(id);
      for (const id of waiting) ids.add(id);
      pending.set(of.objectApiName, ids);
    }
    return [...pending].map(([objectApiName, ids]) => ({
      objectApiName,
      ids: [...ids].slice(0, MAX_HISTORY_PENDING),
    }));
  }

  /** Whether it left some for a resume to delete. */
  get leavesSome(): boolean {
    return this.work.some((w) => !w.counts && w.unread.length + w.waiting.length > 0);
  }

  /** Whether a stop came before it had gone through what the run masked, to delete or to count. */
  get cutShort(): boolean {
    return this.work.some((w) => w.stopped || (!w.counts && w.waiting.length > 0));
  }

  /** Whether it deleted a line, a post or a comment: the org is not as it was. */
  get deletedSome(): boolean {
    return this.work.some(({ done }) => done.deleted + done.commentsDeleted > 0);
  }

  /** What a checkpoint of the run keeps of it: nothing of a run that deletes none. */
  kept(): { history?: HistoryKept } {
    if (!this.deletes) return {};
    const { commentedPosts } = this.run();
    return {
      history: {
        ...{ purge: true, pending: this.pending() },
        ...(commentedPosts ? { commentedPosts } : {}),
        ...(this.wentThrough && this.leavesSome ? { wentThrough: true } : {}),
      },
    };
  }

  /** What a run that deletes them is, as its note and its snapshot keep it. */
  run(): { purge?: true; commentedPosts?: true } {
    if (!this.deletes) return {};
    return { purge: true, ...(this.asked.commentedPosts ? { commentedPosts: true as const } : {}) };
  }

  /** What the end of a run of every record says of them to the maskings it may cover. */
  whole(): { purged: boolean; commentedPosts: boolean } {
    return { purged: this.deletes, commentedPosts: this.asked.commentedPosts === true };
  }

  /**
   * What deleting the lines and posts of `calls` times two hundred records of
   * an object more sends, about: as many as the most it took so far.
   */
  requestsFor(objectApiName: string, calls: number): number {
    return this.workOf(objectApiName)
      .filter((w) => !w.counts)
      .reduce((sum, w) => sum + calls * (w.perCall || 3), 0);
  }

  /**
   * What the run's end says of each history and feed it deletes from; and of
   * each feed it only counts that still holds a value.
   */
  result(): MaskingHistoryRunObject[] {
    return this.work.flatMap((work): MaskingHistoryRunObject[] => {
      const { of, counts, waiting, unread, done } = work;
      const said = {
        objectApiName: of.objectApiName,
        historyObject: of.historyObject,
        ...(of.feed ? { feed: true as const } : {}),
        trackedFields: [...of.trackedFields, ...done.fields].filter(
          (field, i, all) => all.indexOf(field) === i,
        ),
      };
      // Of records none of which was read, none left would say more than is known.
      const known = work.read || waiting.length + unread.length === 0;
      const left = known ? { left: done.left } : {};
      // Where the user may delete no post, their comments keep none of them.
      const forComments = !(counts && this.deletes) && done.commented > 0;
      const commented = forComments ? { commented: done.commented } : {};
      const why = [...done.errors, ...work.why];
      const words = why.length > 0 ? { unread: why.join(' ') } : {};
      if (counts) {
        const notRead = waiting.length + unread.length;
        if (done.left === 0 && notRead === 0) return [];
        const { made, madeBecause } = done;
        return [
          {
            ...said,
            ...left,
            ...(known && (work.past || notRead > 0) ? { atLeast: true as const } : {}),
            ...(this.deletes ? { notDeletable: true as const } : {}),
            ...commented,
            ...(made > 0 ? { made, madeBecause: [...madeBecause] } : {}),
            ...(notRead > 0 ? { notRead } : {}),
            ...(work.stopped ? { stopped: true as const } : {}),
            ...words,
          },
        ];
      }
      return [
        {
          ...said,
          deleted: done.deleted,
          refused: done.refused,
          ...left,
          ...commented,
          ...(done.commentsDeleted > 0 ? { commentsDeleted: done.commentsDeleted } : {}),
          ...(waiting.length > 0 ? { notReached: waiting.length } : {}),
          ...(unread.length > 0 ? { notRead: unread.length } : {}),
          ...words,
        },
      ];
    });
  }

  /** What the run's answer says of them, or nothing when there is nothing to say. */
  said(): { history?: MaskingHistoryRun } {
    const objects = this.result();
    if (!this.deletes && objects.length === 0) return {};
    return { history: { purge: this.deletes, objects } };
  }

  /** The counts the audit trail keeps of a run that deletes them, or that left posts. */
  counts(): Record<string, number> {
    const objects = this.result();
    const lines = objects.filter((o) => !o.feed);
    const feeds = objects.filter((o) => o.feed === true);
    const sum = (
      of: readonly MaskingHistoryRunObject[],
      key: 'deleted' | 'refused' | 'left' | 'made' | 'notRead',
    ): number => of.reduce((total, o) => total + (o[key] ?? 0), 0);
    /** What is left of those read, and how many records were not: neither says the other. */
    const heldBy = (of: readonly MaskingHistoryRunObject[], what: 'history' | 'posts') => ({
      ...(of.every((o) => o.left === undefined) && of.length > 0
        ? {}
        : { [`${what}Left`]: sum(of, 'left') }),
      ...(sum(of, 'notRead') > 0 ? { [`${what}NotRead`]: sum(of, 'notRead') } : {}),
    });
    const made = sum(feeds, 'made');
    return {
      ...(this.deletes
        ? {
            historyDeleted: sum(lines, 'deleted'),
            historyRefused: sum(lines, 'refused'),
            ...heldBy(lines, 'history'),
          }
        : {}),
      ...(feeds.length > 0 && this.deletes
        ? { postsDeleted: sum(feeds, 'deleted'), postsRefused: sum(feeds, 'refused') }
        : {}),
      ...(feeds.length > 0 ? heldBy(feeds, 'posts') : {}),
      ...(made > 0 ? { postsMade: made } : {}),
    };
  }

  /** What the run's end says of them, in a sentence or two; or nothing. */
  sentence(): string {
    return historyRunSentence(this.result());
  }
}

/** Add to `list` what it does not hold yet. */
function noteOnce<T>(list: T[], more: readonly T[]): void {
  for (const one of more) if (!list.includes(one)) list.push(one);
}

/** Why a run made a post of what it wrote, which it asks Salesforce not to: after "because". */
const MADE_BECAUSE: Readonly<Record<PostMadeFor, string>> = {
  refused:
    'the SOAP API of the org, which alone takes an update that makes no post, refused its calls',
  character:
    'a value it wrote holds a character that an update that makes no post cannot carry, or its ' +
    'record is named by a key that does',
  held:
    'it redacts a text only where nobody changed the record since it read it, which an update ' +
    'that makes no post cannot ask',
  duplicate:
    'a duplicate rule refused the update that makes no post, and the org then took the other',
};

/** The reasons of {@link MADE_BECAUSE} the feeds of a run give, each once. */
function madeBecauseWords(objects: readonly MaskingHistoryRunObject[]): string {
  const why = new Set(objects.flatMap((o) => o.madeBecause ?? []));
  return [...why].map((each) => MADE_BECAUSE[each]).join(', and because ');
}

/** What a run's end counts of an object's history or feed. */
type CountOfRun =
  | ('deleted' | 'refused' | 'left' | 'notReached' | 'notRead')
  | ('commented' | 'commentsDeleted' | 'made');

/** `ContactHistory 4, LeadHistory 2`: each object with what `of` counts of it. */
const each = (
  objects: readonly MaskingHistoryRunObject[],
  of: (object: MaskingHistoryRunObject) => number,
): string => objects.map((o) => `${o.historyObject} ${of(o)}`).join(', ');

/**
 * What a run's end says of the field history and the feed posts it deleted,
 * or of the posts it left, in a sentence or two; or nothing when it did
 * neither.
 */
export function historyRunSentence(objects: readonly MaskingHistoryRunObject[]): string {
  const sum = (of: readonly MaskingHistoryRunObject[], key: CountOfRun): number =>
    of.reduce((total, o) => total + (o[key] ?? 0), 0);
  const reason = (of: readonly MaskingHistoryRunObject[]): string => {
    const unread = of.find((o) => o.unread !== undefined)?.unread;
    return unread !== undefined ? ` The org said: ${unread}` : '';
  };
  /** What is left of the records read, when some were. */
  const leftWords = (of: readonly MaskingHistoryRunObject[]): string =>
    of.some((o) => o.left !== undefined)
      ? `, ${sum(of, 'left')} left holding a value of a masked field`
      : '';
  const notReadWords = (of: readonly MaskingHistoryRunObject[], what: string): string => {
    const notReached = sum(of, 'notReached');
    const notRead = sum(of, 'notRead');
    const past = of.some((o) => (o.notReached ?? 0) + (o.notRead ?? 0) > MAX_HISTORY_PENDING);
    return (
      (notReached > 0
        ? ` The ${what} of ${notReached} masked record(s) was not reached before the run stopped.`
        : '') +
      (notRead > 0
        ? ` Whether the ${what} of ${notRead} masked record(s) still holds a value of a masked ` +
          'field is not known.'
        : '') +
      (past
        ? ` A resume goes through ${MAX_HISTORY_PENDING} of them at most, object by object: a ` +
          'verification of the masking says what the others hold.'
        : '')
    );
  };
  const lines = objects.filter((o) => !o.feed);
  const purged = objects.filter((o) => o.feed && o.deleted !== undefined);
  const kept = objects.filter((o) => o.feed && o.deleted === undefined);
  const said: string[] = [];
  if (lines.length > 0) {
    said.push(
      `Field history: ${sum(lines, 'deleted')} line(s) deleted for good ` +
        `(${each(lines, (o) => o.deleted ?? 0)}), ${sum(lines, 'refused')} refused by the org` +
        `${leftWords(lines)}.` +
        notReadWords(lines, 'history') +
        reason(lines) +
        ` ${ARCHIVE_NOT_READ}`,
    );
  }
  if (purged.length > 0) {
    const comments = sum(purged, 'commentsDeleted');
    const commented = sum(purged, 'commented');
    said.push(
      `Feed: ${sum(purged, 'deleted')} post(s) deleted for good ` +
        `(${each(purged, (o) => o.deleted ?? 0)})` +
        (comments > 0 ? `, ${comments} comment(s) with them` : '') +
        `, ${sum(purged, 'refused')} refused by the org${leftWords(purged)}` +
        (commented > 0 ? `, ${commented} of them because people commented on them` : '') +
        '.' +
        (sum(purged, 'refused') > 0 ? ` ${FEED_DELETE_RIGHT}` : '') +
        notReadWords(purged, 'feed') +
        reason(purged),
    );
  }
  if (kept.length > 0) {
    const left = sum(kept, 'left');
    const atLeast = kept.some((o) => o.atLeast) ? 'at least ' : '';
    const made = sum(kept, 'made');
    const all = made === 0 ? ' too' : made < left ? ' all' : '';
    const way = kept.some((o) => o.notDeletable)
      ? ` This user may not delete them. ${FEED_SETUP_WAY}`
      : ` A run asked to delete the field history deletes them${all}.`;
    // Of records the run stopped before, the org said nothing: no refusal is told.
    const notCounted = sum(
      kept.filter((o) => o.stopped),
      'notRead',
    );
    const stop =
      notCounted > 0
        ? ` The run stopped before it counted those of ${notCounted} masked record(s).`
        : '';
    const whose =
      made === 0
        ? 'they say changes this run did not make.'
        : `this run made ${made < left ? `${made} of them` : 'them'}, because ` +
          madeBecauseWords(kept) +
          (made < left ? '; the others say changes it did not make' : '') +
          '.';
    said.push(
      left > 0
        ? `Feed: ${atLeast}${left} post(s) of the masked records still hold a value of a masked ` +
            `field (${each(kept, (o) => o.left ?? 0)}): ${whose}${way}` +
            stop +
            reason(kept)
        : `Feed: whether a post still holds a value of a masked field is not known.${stop}` +
            reason(kept),
    );
  }
  return said.join(' ');
}
