/**
 * What the platform writes with a record a sweep reads (`ForgeRunSweep`):
 * rows the run's user created in the run's window that no automation made,
 * which go with the record they belong to. A sweep reads them as links a tie
 * is read through, and nothing more: never in a class, never counted against
 * the bound of what it takes of one object, never among the records of
 * another part of the run.
 *
 * - A person account's own contact, which the platform makes and deletes
 *   with the account.
 * - The post of a record's creation (`RECORD_CREATED_POST`), which the
 *   platform writes in the record's save when a feed tracks its object.
 * - The posts it writes for a change the run made to a record it created or
 *   wrote over ({@link CHANGE_POSTS}), as the run's user, in the second of the
 *   write. A removal reads them the same way ({@link postedWithRunsWrite}).
 *
 * Counted against the bound, the contacts of two person accounts put an
 * object of 9 999 contacts a flow made past it, and the read after the run
 * said it could not look at it; counted for another part of a run taken up,
 * they were said left by the part removed, which its own sweep never counts.
 */

import { RECORD_CREATED_POST } from '../../core/common/platformRecords.js';
import { SAME_SAVE_MS, TIE_LEAD_MS, type SweepAnchor } from './sweepTies.js';

/**
 * The feed items the platform writes as a record whose feed is tracked is
 * updated, as the user who updates it, in the second of the write: a change
 * of a tracked field, and a change of a case's status. Probed on a scratch
 * org, an update of a case under the user a run writes as wrote one of each.
 */
export const CHANGE_POSTS: ReadonlySet<string> = new Set(['TrackedChange', 'ChangeStatusPost']);

/**
 * How long after it went a call the run was cut during may still have
 * written: the minute a sweep reads past a run's last write.
 */
const CUT_CALL_MS = 60_000;

/** Of {@link CHANGE_POSTS}, the one the API inserts for nobody: whoever wrote it, no call did. */
const NEVER_INSERTED = 'TrackedChange';

/** The types of every post the platform writes with a record: of its creation, and of a change. */
const PLATFORM_POSTS: ReadonlySet<string> = new Set([RECORD_CREATED_POST.value, ...CHANGE_POSTS]);

/**
 * Of the types of the posts the platform writes with a record, those the
 * rows of an insert call hold and the API takes, each once; undefined for a
 * call of an object other than the feed item. A post of any other of them, met
 * where the call's rows are looked for, is none of the call's
 * (`ForgeRunStore.sent`): a tracked change never is, which the API refuses.
 */
export function platformPostsIn(
  objectApiName: string,
  payloads: ReadonlyArray<Record<string, unknown>>,
): string[] | undefined {
  if (objectApiName !== RECORD_CREATED_POST.objectApiName) return undefined;
  const types = payloads.map((payload) => payload[RECORD_CREATED_POST.field]);
  return [...PLATFORM_POSTS].filter((type) => type !== NEVER_INSERTED && types.includes(type));
}

/**
 * Whether `row`, a feed item read where the rows of insert calls are looked
 * for, is one the platform wrote: of a type it writes with a record, and none
 * of those the calls' rows hold (`sent`, {@link platformPostsIn}).
 */
export function platformPostAmong(
  row: Record<string, unknown>,
  sent: ReadonlySet<string>,
): boolean {
  const type = row[RECORD_CREATED_POST.field];
  return typeof type === 'string' && PLATFORM_POSTS.has(type) && !sent.has(type);
}

/** What tells a row a sweep read as one the platform wrote with a record. */
export interface PlatformFlags {
  /** A person account's own contact. */
  personContact?: true;
  /** The platform's post of a record's creation. */
  recordCreatedPost?: true;
  /** The platform's post of a change the run wrote ({@link CHANGE_POSTS}). */
  runChangePost?: true;
}

/** A row a sweep read, as far as the rules here need it. */
export interface PlatformRow extends PlatformFlags {
  id: string;
  /** Its lookups read, field by field, to a record id's first fifteen characters. */
  references: ReadonlyArray<{ field: string; key: string }>;
}

/** A record by its first fifteen characters: the same record, whichever length its id is written in. */
function recordKey(id: string): string {
  return id.slice(0, 15);
}

/**
 * The types of the posts the platform writes with a record — of its creation
 * (`RECORD_CREATED_POST`), of a change ({@link CHANGE_POSTS}) — that are
 * read as its own on `objectApiName`: every one, but on the object of a call
 * the run stopped during, or of a job no answer came from
 * (`SweepInput.calledObjects`), a tracked change alone. The API takes an
 * insert of a status post and of a creation post — probed on a scratch org,
 * only a TrackedChange was refused —, so one the cut call may have written
 * is read as the rest, and the call is not settled while it is there. Read
 * as the platform's, it was out of the listing, and the call was settled
 * with its row in the org; and a tracked change read as the rest kept a call
 * that cannot have written it named, until a sweep deleted that history.
 */
export function postsReadAsPlatforms(
  objectApiName: string,
  calledObjects: readonly string[] = [],
): ReadonlySet<string> {
  const called = calledObjects.some((one) => one.toLowerCase() === objectApiName.toLowerCase());
  return called ? new Set([NEVER_INSERTED]) : PLATFORM_POSTS;
}

/** Whether the platform wrote `row` with a record: a link of a tie, and nothing more. */
export function platformWritten(row: PlatformFlags): boolean {
  return row.personContact === true || row.recordCreatedPost === true || row.runChangePost === true;
}

/**
 * Of the rows the platform wrote with a record ({@link platformWritten}),
 * by key, those a row it may take reaches, through them alone: a tie is read
 * through those, and only through those. Nothing more is read for the rest —
 * neither what the run's records point at among them, nor when the records
 * of the run they hang from were created: a sweep of 100 000 person
 * accounts' contacts nothing hung under sent one query of each per 200
 * contacts, 1 000 in all, for no record it could take.
 */
export function platformLinksReached(
  found: ReadonlyMap<string, readonly PlatformRow[]>,
): Set<string> {
  const platform = new Map<string, PlatformRow>();
  for (const rows of found.values()) {
    for (const row of rows) if (platformWritten(row)) platform.set(recordKey(row.id), row);
  }
  const reached = new Set<string>();
  if (platform.size === 0) return reached;
  const next: PlatformRow[] = [];
  const reach = (row: PlatformRow): void => {
    for (const { key } of row.references) {
      const link = platform.get(key);
      if (!link || reached.has(key)) continue;
      reached.add(key);
      next.push(link);
    }
  };
  for (const rows of found.values()) {
    for (const row of rows) if (!platformWritten(row)) reach(row);
  }
  for (let link = next.pop(); link; link = next.pop()) reach(link);
  return reached;
}

/** The record a feed item is posted on, by key. */
function postedOn(post: PlatformRow): string | undefined {
  return post.references.find((one) => one.field === RECORD_CREATED_POST.parent)?.key;
}

/**
 * Whether a post of {@link CHANGE_POSTS} records a write of the run's: posted
 * on a record the run created or wrote over, by the run's user, in the span it
 * wrote that record in and the second after — the span of its object's writes
 * where the run dated them, the run's otherwise. What came later, or as the
 * Automated Process user, is an automation's change, and stays in its class.
 * Of a record a call cut short was writing (`SweepAnchor.cut`), the span ends
 * a minute later: when the org saved it is not known, and a post left out of
 * every class is a post no sweep deletes.
 * Which fields the post names is not read: the change of a record the run
 * wrote, in the span the run wrote it in, is taken for that write's.
 *
 * Of a record the run created, that is a lookup written once its record was
 * there, or a status given back. The span is the run's, a record created in
 * its first call being written again in its last. In no class, such a post
 * goes with its record, which the removal takes over it
 * ({@link postedWithRunsWrite}): read there by its date, one dated the second
 * after the run's last write held the record back.
 *
 * @param anchors - The run's records, by key, as a sweep ties records to them.
 * @param runSpan - The run's writes, first and last, epoch milliseconds on the org's clock.
 * @param user - The run's user, by key.
 */
export function runsChangeOf(
  anchors: ReadonlyMap<string, SweepAnchor>,
  runSpan: { from: number; to: number },
  user: string,
): (post: PlatformRow & { creator: string; created: number }) => boolean {
  return (post) => {
    const parent = postedOn(post);
    const anchor = parent !== undefined ? anchors.get(parent) : undefined;
    if (!anchor || post.creator !== user) return false;
    const dated = anchor.kind === 'overwritten' && Number.isFinite(anchor.from + anchor.to);
    const from = dated ? anchor.from : runSpan.from;
    const to = dated ? anchor.to : runSpan.to;
    const trail = anchor.cut ? CUT_CALL_MS : SAME_SAVE_MS;
    return post.created >= from - TIE_LEAD_MS && post.created <= to + trail;
  };
}

/**
 * Whether `row`, a feed item on a record of the run a removal is about to
 * take, is the platform's post of a change the run made to it: a post of
 * {@link CHANGE_POSTS} of the run's user, no later than the second after a
 * part of the run wrote last. Read by its date alone, that of the run's last
 * write was added since the run, and kept the record it is the history of.
 * False where the run's user is not known.
 *
 * @param wrote - The run's user, by key, and the spans its parts wrote in,
 *   epoch milliseconds on the org's clock.
 */
export function postedWithRunsWrite(
  row: Record<string, unknown>,
  wrote: {
    user: string | undefined;
    spans: ReadonlyArray<{ start: number; end: number }>;
  },
): boolean {
  const { Type: type, CreatedById: creator, CreatedDate: created } = row;
  if (typeof type !== 'string' || !CHANGE_POSTS.has(type)) return false;
  if (typeof creator !== 'string' || recordKey(creator) !== wrote.user) return false;
  const at = typeof created === 'string' ? Date.parse(created) : Number.NaN;
  return wrote.spans.some(
    ({ start, end }) => at >= start - TIE_LEAD_MS && at <= end + SAME_SAVE_MS,
  );
}
