/**
 * What ties a record a sweep found to the run it sweeps after, and so which
 * class it falls in: computed from what the sweep read, reading nothing.
 *
 * A sweep once took everything the run's user created in the run's window,
 * tied to the run or not. Two runs of the same user then swept each other's
 * records — on an org every session writes to as one user, and in a client
 * sandbox SandForge signs in to as the admin or the integration user — and a
 * two-hour load took the work done by hand meanwhile. The other way round,
 * one asset made by hand refused the whole sweep, though the target's flow had
 * hung the client's 66 assets under the run's cases. What the run's user
 * created is not enough either: a quote line the platform copied from an
 * opportunity line the run inserted carries the run's user as its creator, as
 * the run's own lines do. A record is the run's when it is tied to what the
 * run wrote, and when it came soon enough after it.
 *
 * Tied, one of three ways:
 * - under: one of its lookups points at a record of the run (a task's
 *   `WhatId` at the case the run created);
 * - pointed at: a record of the run points at it (`Case.AssetId` at the
 *   asset the case's flow created);
 * - in a chain: it points at a record already tied, {@link TIE_DEPTH} links
 *   at most (a feed comment on the feed item of a case: two).
 *
 * The records of the run a record is tied to: those it created, and those it
 * only wrote over (a Sync run's updates and matched upserts), which tie no
 * more than `madeOver`. Never those it only linked to — the standard price
 * book, an account it matched, a user: a task made under an account the run
 * pointed at is not the run's.
 *
 * Then by when it was created, against the record of the run it is tied to
 * (in a chain, the record at its end):
 * - from {@link TIE_LEAD_MS} before to {@link MADE_WITHIN_MS} after: `made`,
 *   and of them `sameSave` within {@link SAME_SAVE_MS} — the same save, what
 *   a flow running in the transaction creates;
 * - past that, up to {@link LATE_WITHIN_MS}, and before the removal began:
 *   `late`, what a queued job, a scheduled path or a platform event's
 *   subscriber made, listed and kept unless asked for;
 * - created by the org's Automated Process user, tied, within the same
 *   fifteen minutes: `late` too — that user creates for much else than a run,
 *   and is never taken unasked;
 * - later still, it is no longer told from hand work: tied to nothing.
 *
 * A record of a call the run never had the answer of, told by the values the
 * call sent (`callRowsRecognized.ts`), is `made` too, whenever it came: it is
 * the run's own, named by none of its lines. It ties what is under it as the
 * records the run names do, a removal already begun or not.
 *
 * What the run's user created in the run's window tied to nothing is
 * `untied`: listed, kept unless asked for. Anything else found — tied to
 * nothing outside the window, or by Automated Process — is in no class.
 */

/**
 * How long before the record of the run it is tied to a record may have been
 * created and still be its: the org dates a record to the second, and a
 * child saved in the same transaction as its parent can be dated a second
 * before it. One dated earlier than that was there before its record: it is
 * no work of the run's.
 */
export const TIE_LEAD_MS = 2_000;

/**
 * Within this of the record of the run it is tied to, a record is of the same
 * save (`sameSave`): what a flow running in the transaction creates. Measured
 * in an org on an insert of 150 contacts with two flows and a workflow rule:
 * 0 s between the creation of a record and the last change its own save made
 * to it. Two seconds let the save go past a second or two of the org's clock.
 * What a trigger slower than that creates is `made` and not `sameSave`: it is
 * said apart from the save's, and taken with it all the same.
 */
export const SAME_SAVE_MS = 2_000;

/**
 * At most this after the record of the run it is tied to, a record is `made`
 * for the run: what an asynchronous path writes seconds after the save. What
 * a busier org runs later than that is `late`, listed and kept unless asked
 * for: too short, this leaves records behind and says so; too long, it would
 * take what a person made.
 */
export const MADE_WITHIN_MS = 60_000;

/**
 * At most this after the record of the run it is tied to, a record is `late`:
 * tied, but later than an asynchronous path writes: a scheduled path, a job
 * that waited in the queue. Past it, a record is not told from what a person
 * made by hand under the run's records, and is left alone.
 */
export const LATE_WITHIN_MS = 15 * 60_000;

/**
 * Links a chain follows at most, from a record found to the record of the
 * run it ends at: a feed comment on a feed item of a case is two.
 */
export const TIE_DEPTH = 3;

/**
 * The most ids of what the sweeps of a run found made for it kept for the
 * next one, per object: what a sweep reads at most of one (`SWEEP_OBJECT_BOUND`).
 */
export const MADE_KEPT_PER_OBJECT = 10_000;

/**
 * What the sweeps of a run found made for it, to keep beside the run for the
 * next one (`SweepTies.madeEarlier`): those kept, then those this sweep
 * found, each once by the first fifteen characters of its id,
 * {@link MADE_KEPT_PER_OBJECT} per object at most — an object by the first
 * three characters of its ids. What does not read as an id is left out: every
 * id kept ends up in a delete.
 *
 * What the sweep said gone — deleted, gone at its delete, or no longer in the
 * org once the run's records went (`SweepParts.gone`) — is kept no more, kept
 * before or found now. Run for real on the trap org, a load's mapping kept as
 * made late 25 duplicate record items its removal had said no longer in the
 * org, for a later --sweep-late to look for.
 */
export function madeKept(
  earlier: readonly string[] | undefined,
  found: Iterable<string>,
  gone: Iterable<string> = [],
): string[] {
  const seen = new Set<string>([...gone].map((id) => id.slice(0, 15)));
  const perObject = new Map<string, number>();
  const kept: string[] = [];
  for (const id of [...(earlier ?? []), ...found]) {
    const key = id.slice(0, 15);
    if (!/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(id) || seen.has(key)) continue;
    const object = key.slice(0, 3);
    const count = perObject.get(object) ?? 0;
    if (count >= MADE_KEPT_PER_OBJECT) continue;
    seen.add(key);
    perObject.set(object, count + 1);
    kept.push(id);
  }
  return kept;
}

/** The class a record a sweep found falls in (`ForgeSweepClasses`). */
export type SweepClass = 'made' | 'madeOver' | 'late' | 'untied';

/**
 * When a record a sweep takes goes, against the run's own records:
 * - `before`: deleted by the sweep before the run's records, as ever;
 * - `with`: under a record the run created by a chain of lookups the org
 *   deletes along with what they point at — it goes in cascade with it;
 * - `after`: a record of the run points at it by a lookup the org refuses
 *   its delete for (`Case.AssetId`): it can go only once that record is gone.
 *   Or by one the org deletes that record along by, however far down: the
 *   household account a trigger made for the run's contact. Deleted first, it
 *   took a contact its removal then said kept, as someone had changed it.
 */
export type SweepTurn = 'before' | 'with' | 'after';

/** A record of the run's, as a sweep ties records to it. */
export interface SweepAnchor {
  /** `created`: the run created it, and its removal deletes it. `overwritten`: the run only wrote over it. */
  kind: 'created' | 'overwritten';
  /**
   * When the run wrote it, in epoch milliseconds on the org's clock: a
   * created record's `CreatedDate`, both ends; a record written over, the
   * span of the writes. NaN when it could not be read: the run's span is
   * taken then ({@link SweepTieInput.runSpan}).
   */
  from: number;
  to: number;
  /**
   * Set of a record written over by a call the run never had the answer of:
   * `to` is then no later than when that call went, not when the org saved it.
   */
  cut?: true;
  /**
   * Set of a record the sweep found and told, by its values, to be one of a
   * call the run never had the answer of: `created` by the run, and deleted
   * by the sweep, not by the removal of the records the run names.
   */
  ofCall?: true;
}

/** A lookup of a record found, to a record a sweep knows. */
export interface SweepReference {
  /** The record it points at, by its first fifteen characters. */
  key: string;
  /** Whether the org deletes the record found along with the one it points at (`cascadeDelete`). */
  cascade: boolean;
}

/** A record a sweep found, as its ties are told. */
export interface SweepCandidate {
  /** Its id, by its first fifteen characters. */
  key: string;
  /** When it was created, in epoch milliseconds on the org's clock. */
  created: number;
  /** Created by the org's Automated Process user rather than the run's. */
  automatedProcess: boolean;
  /** Its lookups to records the sweep knows: the run's, and the others found. */
  references: readonly SweepReference[];
  /**
   * Created by the run's user while the org could still be running a call of
   * the run on its object: past the run's window, or once an earlier removal
   * had begun, it may be that call's.
   */
  mayBeOfCall?: true;
}

/** A lookup of a record of the run to a record found. */
export interface SweepPointer {
  /** The record of the run, by key. */
  from: string;
  /** The record found it points at, by key. */
  to: string;
  /** Whether the org refuses the found record's delete while the lookup names it (`restrictedDelete`). */
  restricted: boolean;
  /** Set when the org deletes the record of the run along with the found one (`cascadeDelete`). */
  cascade?: true;
}

/** What the ties are told from. */
export interface SweepTieInput {
  /** The records of the run's, by key. */
  anchors: ReadonlyMap<string, SweepAnchor>;
  candidates: readonly SweepCandidate[];
  pointers: readonly SweepPointer[];
  /** The span of the run's writes on the org's clock, epoch milliseconds: the time of a record of the run that could not be read. */
  runSpan: { from: number; to: number };
  /** The run's window, epoch milliseconds: what the run's user created in it tied to nothing is `untied`. */
  window: { from: number; to: number };
  /** When the removal began, epoch milliseconds: a record created since is its doing, in no class. */
  removalBegan: number;
  /** Keys an earlier sweep found `made`, whose tie a removal since may have cleared: `made` still. */
  madeEarlier?: ReadonlySet<string>;
  /**
   * Keys an earlier sweep found `late` and left, whose tie a removal or a
   * reload's purge since may have cleared: `late` still, taken only when
   * what came late is asked for.
   */
  lateEarlier?: ReadonlySet<string>;
}

/** What a sweep tells of one record it found. */
export interface SweepTie {
  class: SweepClass;
  /** Of `made`, created within {@link SAME_SAVE_MS} of its record. */
  sameSave: boolean;
  /** Of `made`, a record of a call of the run no answer came for ({@link SweepAnchor.ofCall}). */
  ofCall?: true;
  turn: SweepTurn;
}

/** Whether the removal deletes the record itself: one a sweep tells to be a call's is the sweep's to delete. */
function deletedByTheRemoval(anchor: SweepAnchor | undefined): boolean {
  return anchor?.kind === 'created' && !anchor.ofCall;
}

/** The rank of a class among those a record's ties give it: the best wins. */
const RANK: Readonly<Record<Exclude<SweepClass, 'untied'>, number>> = {
  made: 3,
  madeOver: 2,
  late: 1,
};

/**
 * How far `at` stands from a span: 0 inside it, negative before it, positive
 * after it.
 */
function gapTo(at: number, from: number, to: number): number {
  if (at < from) return at - from;
  if (at > to) return at - to;
  return 0;
}

/**
 * The class a record created at `created` takes from one record of the run,
 * or undefined when that tie is too far apart in time to tell it.
 */
function classFrom(
  candidate: SweepCandidate,
  anchor: SweepAnchor,
  input: SweepTieInput,
): { class: Exclude<SweepClass, 'untied'>; sameSave: boolean } | undefined {
  const known = Number.isFinite(anchor.from) && Number.isFinite(anchor.to);
  const from = known ? anchor.from : input.runSpan.from;
  const to = known ? anchor.to : input.runSpan.to;
  const gap = gapTo(candidate.created, from, to);
  if (!(gap >= -TIE_LEAD_MS)) return undefined;
  if (gap > LATE_WITHIN_MS) return undefined;
  if (candidate.automatedProcess || gap > MADE_WITHIN_MS) return { class: 'late', sameSave: false };
  if (anchor.kind === 'overwritten') return { class: 'madeOver', sameSave: false };
  return { class: 'made', sameSave: Math.abs(gap) <= SAME_SAVE_MS };
}

/**
 * The tie of each record found that has one, by key: its class, whether it
 * is of the same save, and when it goes against the run's own records. A
 * record in no class is absent.
 */
export function sweepTiesOf(input: SweepTieInput): Map<string, SweepTie> {
  const candidates = new Map(input.candidates.map((candidate) => [candidate.key, candidate]));
  // Per record found, the records of the run its ties end at, each with the
  // fewest links it took to get there.
  const roots = new Map<string, Map<string, number>>();
  const reach = (key: string, anchor: string, links: number): boolean => {
    const held = roots.get(key) ?? new Map<string, number>();
    const known = held.get(anchor);
    if (known !== undefined && known <= links) return false;
    held.set(anchor, links);
    roots.set(key, held);
    return true;
  };

  // One link: under a record of the run, or pointed at by one.
  for (const candidate of input.candidates) {
    for (const reference of candidate.references) {
      if (input.anchors.has(reference.key)) reach(candidate.key, reference.key, 1);
    }
  }
  for (const pointer of input.pointers) {
    if (input.anchors.has(pointer.from) && candidates.has(pointer.to)) {
      reach(pointer.to, pointer.from, 1);
    }
  }
  // A chain: pointing at a record found that is tied, a link further. A
  // cycle ends as nothing more is reached, and no chain is longer than
  // TIE_DEPTH links.
  for (let pass = 2; pass <= TIE_DEPTH; pass++) {
    let grew = false;
    for (const candidate of input.candidates) {
      for (const reference of candidate.references) {
        for (const [anchor, links] of roots.get(reference.key) ?? []) {
          if (reference.key === candidate.key || links + 1 > TIE_DEPTH) continue;
          if (reach(candidate.key, anchor, links + 1)) grew = true;
        }
      }
    }
    if (!grew) break;
  }

  // Whether the org takes a record found along with a record the run created:
  // a cascading lookup to it, or to a record found that goes so.
  // Told once per record from its own place: a record reached deeper in a
  // chain has fewer links left, and is told again from there.
  const goesWith = new Map<string, boolean>();
  const withCreated = (key: string, links: number, seen: Set<string>): boolean => {
    const known = links === 1 ? goesWith.get(key) : undefined;
    if (known !== undefined) return known;
    const candidate = candidates.get(key);
    if (!candidate || links > TIE_DEPTH || seen.has(key)) return false;
    seen.add(key);
    const goes = candidate.references.some(
      (reference) =>
        reference.cascade &&
        (deletedByTheRemoval(input.anchors.get(reference.key)) ||
          withCreated(reference.key, links + 1, seen)),
    );
    seen.delete(key);
    if (links === 1) goesWith.set(key, goes);
    return goes;
  };
  const restricted = new Set(
    input.pointers
      .filter((pointer) => pointer.restricted && input.anchors.has(pointer.from))
      .map((pointer) => pointer.to),
  );
  const over = overTheRuns(input, (key) => input.anchors.get(key)?.kind === 'created');

  const ties = new Map<string, SweepTie>();
  for (const candidate of input.candidates) {
    // A record created once the removal was under way is its doing, unless a
    // call of the run may have written it since: tied to nothing then.
    const since = !(candidate.created < input.removalBegan);
    const ofCall = input.anchors.get(candidate.key)?.ofCall === true;
    let best: { class: Exclude<SweepClass, 'untied'>; sameSave: boolean } | undefined = ofCall
      ? { class: 'made', sameSave: false }
      : undefined;
    for (const root of ofCall ? [] : (roots.get(candidate.key)?.keys() ?? [])) {
      const anchor = input.anchors.get(root);
      // Since the removal began, only what a call that wrote after it brought.
      if (!anchor || (since && !anchor.ofCall)) continue;
      const told = classFrom(candidate, anchor, input);
      if (!told) continue;
      if (!best || RANK[told.class] > RANK[best.class]) best = told;
      else if (told.class === best.class && told.sameSave) best = told;
    }
    if (since && !candidate.mayBeOfCall && !best) continue;
    if (!best && input.madeEarlier?.has(candidate.key) && !candidate.automatedProcess) {
      best = { class: 'made', sameSave: false };
    }
    if (!best && input.lateEarlier?.has(candidate.key)) best = { class: 'late', sameSave: false };
    const turn: SweepTurn = restricted.has(candidate.key)
      ? 'after'
      : withCreated(candidate.key, 1, new Set())
        ? 'with'
        : over.has(candidate.key)
          ? 'after'
          : 'before';
    if (best) {
      ties.set(candidate.key, { ...best, ...(ofCall ? { ofCall: true as const } : {}), turn });
      continue;
    }
    const inWindow = candidate.created >= input.window.from && candidate.created <= input.window.to;
    if (!candidate.automatedProcess && (inWindow || candidate.mayBeOfCall)) {
      ties.set(candidate.key, { class: 'untied', sameSave: false, turn });
    }
  }
  return ties;
}

/**
 * The objects of which a record found may be tied to the run by a lookup of
 * the run's records that could not be read: the object it points at, and
 * those of the records that hang from the ones found of it, as far as a chain
 * goes.
 *
 * @param objectOf - The object of each record a sweep knows, by key.
 * @param target - The object the lookup points at; every one found when not
 *   even the lookups of the run's object could be read.
 */
export function objectsMaybeTied(
  candidates: readonly SweepCandidate[],
  objectOf: ReadonlyMap<string, string>,
  target: string | undefined,
): string[] {
  const reached = new Set(
    candidates
      .filter(({ key }) => target === undefined || objectOf.get(key) === target)
      .map(({ key }) => key),
  );
  for (let links = 2; links <= TIE_DEPTH; links++) {
    const further = candidates.filter(
      ({ key, references }) => !reached.has(key) && references.some((to) => reached.has(to.key)),
    );
    for (const { key } of further) reached.add(key);
  }
  return [...new Set([...reached].flatMap((key) => objectOf.get(key) ?? []))];
}

/**
 * Of the records found, the keys of those whose delete would take along a
 * record of the run that `stays`: the one it hangs from in cascade, and what
 * that one hangs from so in turn.
 */
export function overTheRuns(
  { candidates, pointers }: Pick<SweepTieInput, 'candidates' | 'pointers'>,
  stays: (key: string) => boolean,
): Set<string> {
  const found = new Map(candidates.map((candidate) => [candidate.key, candidate]));
  const over = new Set(
    pointers.filter(({ from, cascade }) => cascade && stays(from)).map(({ to }) => to),
  );
  // Read on as it grows: what is added is gone through in turn.
  for (const key of over) {
    for (const to of found.get(key)?.references ?? []) {
      if (to.cascade && found.has(to.key)) over.add(to.key);
    }
  }
  return over;
}

/**
 * Of the records a sweep found, the keys of those the org no longer holds
 * once the sweep and the removal are through, told before either deletes
 * anything: those the sweep sends, but one the org refuses for a record that
 * stays and points at it (`restrictedDelete`), or that would take one along
 * ({@link overTheRuns}), and those that go in cascade with a record that goes.
 *
 * @param sent - The keys of the records found that the sweep sends.
 * @param runGoes - Whether the removal takes the record of the run of that key.
 */
export function goneOnceThrough(
  { candidates, pointers }: Pick<SweepTieInput, 'candidates' | 'pointers'>,
  sent: ReadonlySet<string>,
  runGoes: (key: string) => boolean,
): Set<string> {
  const refused = overTheRuns({ candidates, pointers }, (key) => !runGoes(key));
  for (const { from, to, restricted } of pointers) {
    if (restricted && !runGoes(from)) refused.add(to);
  }
  const gone = new Set([...sent].filter((key) => !refused.has(key)));
  let grew = true;
  while (grew) {
    grew = false;
    for (const { key, references } of candidates) {
      if (gone.has(key) || refused.has(key)) continue;
      if (!references.some((to) => to.cascade && (gone.has(to.key) || runGoes(to.key)))) continue;
      gone.add(key);
      grew = true;
    }
  }
  return gone;
}

/**
 * The ties of {@link sweepTiesOf} where some of the records found are left
 * whatever is asked (`left`): what hangs from them alone is left with them —
 * the task a flow opened on a contact that stays is that contact's —, and
 * what is tied to the run by another way keeps the class of that way.
 *
 * @param left - The keys of the records found that are left.
 * @returns The ties, and the keys of what is left: `left`, with what hangs
 *   from nothing else of the run's.
 */
export function sweepTiesLeaving(
  input: SweepTieInput,
  left: ReadonlySet<string>,
): { ties: Map<string, SweepTie>; left: Set<string> } {
  const ties = sweepTiesOf(input);
  const all = new Set(left);
  if (left.size === 0) return { ties, left: all };
  const without = sweepTiesOf({
    ...input,
    candidates: input.candidates.filter(({ key }) => !left.has(key)),
  });
  for (const [key, tie] of ties) {
    if (left.has(key) || tie.class === 'untied') continue;
    const own = without.get(key);
    if (own === undefined || own.class === 'untied') all.add(key);
    else ties.set(key, own);
  }
  return { ties, left: all };
}
