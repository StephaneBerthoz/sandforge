/**
 * The records created while a masking of whole objects was under way, too late
 * for it to mask them.
 *
 * A run reads each object once, page after page by Id. A record created after
 * the page it would have been in kept its real values, and nothing said so:
 * the run ended in success, and its verification reads the records kept alone.
 * As the run ends, each object is read once more for the records created since
 * an hour before the run began, on the org's clock; those it did not read and
 * that hold a value to mask (`lateRecords.ts`) are counted and named, and left
 * as they are.
 *
 * What the run read is told apart by Id, never by the date: the date only
 * keeps that read short. Of a run that keeps the values first, its snapshot
 * says it, read again from its file, one object at a time, and only once a
 * record came. Of one that keeps none, the pages are read with their creation
 * date, and the Ids of the records created since that hour are held, those
 * alone: a run over a million older records holds none of them.
 *
 * The hour is for the records the org had not shown yet: it dates a record as
 * it is inserted, and shows it once its transaction ends. One inserted minutes
 * before the run began, and shown once the run had read past it, kept its
 * values without a word when the run looked from when it began.
 *
 * A resume looks from where the first run did, over the objects that run had
 * finished too. What cannot be looked for is said so, never taken for none.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { idKey } from '../forge/sample/sampleRank.js';
import { soqlDateTimeOf } from '../sync/SyncDelta.js';
import { firstNamed, type HeldBySnapshot, type MaskedWork } from './heldBySnapshot.js';
import type { LateRecords } from './lateRecords.js';
import { MAX_CHECKPOINT_REFUSED, type MaskingProgress } from './MaskingCheckpointStore.js';
import type { IdPage } from './maskingPages.js';
import type { SliceBounds } from './slices/sliceStatement.js';

/** The field an org dates a record's creation in. */
const CREATED_DATE = 'CreatedDate';

/**
 * How long before a run began it looks from: past the longest transaction that
 * was open then, and the minutes this machine's clock may be ahead, where the
 * org does not say its own. Going back too far reads more, and counts nothing
 * more.
 */
const LOOKED_BACK_MS = 60 * 60 * 1_000;

/** The moment {@link LOOKED_BACK_MS} before one, as an org's clock gave it. */
export function lookedBackFrom(at: string): string {
  return new Date(Date.parse(at) - LOOKED_BACK_MS).toISOString();
}

/** What is asked of the org. */
export interface MeanwhileOrg<T extends MaskedWork> {
  /** Its time now. */
  serverTime(): Promise<unknown>;
  /** The fields the user reads of an object. */
  fields(objectApiName: string): Promise<ReadonlyArray<{ name: string }>>;
  /** A page of the records of an object the run holds to, by Id, within `bounds`. */
  page(of: T, bounds: SliceBounds, fields: string): Promise<IdPage>;
  /** Whether the run is to make no call more. */
  halted(): boolean;
}

/** An object whose records created while the run went could not be looked for, and why. */
export interface NotLookedFor {
  objectApiName: string;
  why: string;
  /** Set when a new run could not look for them either: the object dates no record. */
  undated?: true;
}

type Rows = ReadonlyArray<Record<string, unknown>>;

/** See the module's comment. */
export class CreatedMeanwhile<T extends MaskedWork> {
  /** Of a run that keeps no value, per object, the records created since where it looks from that a run read. */
  private readonly read = new Map<string, Set<string>>();
  /** The objects of which the run a resume carries on read more of them than it kept by Id. */
  private readonly notAllKept = new Set<string>();
  /** The objects whose pages are read with their creation date. */
  private readonly dated = new Set<string>();

  private constructor(
    private readonly org: MeanwhileOrg<T>,
    private readonly late: LateRecords,
    private readonly copies: HeldBySnapshot | undefined,
  ) {}

  /**
   * Before the first read of a run: note, beside where each object stands,
   * where its end looks from. Of a run that keeps the values first, its
   * snapshot began it: what came since is what that snapshot may not hold. An
   * object a resume carries on keeps what the first run noted; of one stopped
   * by a version that noted nothing, its snapshot says it, if it took one.
   *
   * @param late - Which of the records that came are left with values, and who created them.
   * @param copies - The records its snapshot holds, of a run that keeps the values first.
   */
  static async of<T extends MaskedWork>(
    work: readonly T[],
    org: MeanwhileOrg<T>,
    late: LateRecords,
    copies: HeldBySnapshot | undefined,
  ): Promise<CreatedMeanwhile<T>> {
    const meanwhile = new CreatedMeanwhile(org, late, copies);
    const takenAt = Date.parse(copies?.takenAt ?? '');
    let since: string | undefined;
    for (const { progress } of work) {
      if (
        progress.meanwhile === undefined &&
        (Number.isFinite(takenAt) || !begunBefore(progress))
      ) {
        since ??= await lookedForFrom(org, Number.isFinite(takenAt) ? takenAt : Date.now());
        progress.meanwhile = { since, records: 0, ids: [] };
      }
      meanwhile.takeUp(progress);
    }
    return meanwhile;
  }

  private takeUp({ objectApiName, meanwhile, refused, unconfirmed = [] }: MaskingProgress): void {
    if (this.copies || !meanwhile) return;
    // Those a resume tries again, or reads back, by Id.
    const again = [...refused, ...unconfirmed.map((row) => row.id)];
    this.read.set(objectApiName, new Set([...meanwhile.ids, ...again].map(idKey)));
    if (meanwhile.records > meanwhile.ids.length) this.notAllKept.add(objectApiName);
  }

  /** The fields a page of an object is read with: its creation date too, where the run needs it. */
  async select(objectApiName: string, fields: string): Promise<string> {
    if (this.copies || !(await this.dates(objectApiName))) return fields;
    this.dated.add(objectApiName);
    return `${fields}, ${CREATED_DATE}`;
  }

  /** Of a page read with {@link select}, hold the records created since then; take the date off. */
  pageRead({ objectApiName, meanwhile }: MaskingProgress, rows: Rows): void {
    if (!meanwhile || !this.dated.has(objectApiName)) return;
    const since = Date.parse(soqlDateTimeOf(meanwhile.since));
    const ids: string[] = [];
    for (const row of rows as Array<Record<string, unknown>>) {
      const created = Date.parse(String(row[CREATED_DATE]));
      delete row[CREATED_DATE];
      // One that came with no date is held too: it was read, whenever it was created.
      if (!(created < since)) ids.push(String(row.Id));
    }
    this.hold(objectApiName, meanwhile, ids);
  }

  private hold(
    objectApiName: string,
    meanwhile: NonNullable<MaskingProgress['meanwhile']>,
    ids: readonly string[],
  ): void {
    const read = this.read.get(objectApiName) ?? new Set<string>();
    this.read.set(objectApiName, read);
    // A resume reads again the end of the page the run before it stopped in.
    const fresh = ids.filter((id) => !read.has(idKey(id)));
    if (fresh.length === 0) return;
    for (const id of fresh) read.add(idKey(id));
    meanwhile.records += fresh.length;
    meanwhile.ids = firstNamed([...meanwhile.ids, ...fresh]);
  }

  /**
   * As the run ends, count and name in each object what was created while it
   * went and that no run read: left for want of a copy, or, of a run that
   * keeps no value, put with what its resume tries again by Id.
   *
   * @param stopped - Whether it was stopped with records left: its resume looks for them.
   * @returns The objects it could not look in.
   */
  async count(work: readonly T[], stopped: boolean): Promise<NotLookedFor[]> {
    const not: NotLookedFor[] = [];
    if (stopped) return not;
    const untold = ({ tally }: T, why: Omit<NotLookedFor, 'objectApiName'>): void => {
      tally.createdUntold = true;
      not.push({ objectApiName: tally.objectApiName, ...why });
    };
    for (const of of work) {
      const { tally, progress } = of;
      const { afterId, done } = progress;
      // An object that held none past where it stands is read on from there apart (`filledSince.ts`).
      const readOnApart = tally.total === 0 && !done;
      if (readOnApart && afterId === undefined) continue;
      try {
        const why = await this.look(of, readOnApart ? { untilId: afterId } : {});
        if (why !== undefined) untold(of, why);
      } catch (err: unknown) {
        untold(of, { why: extractErrorMessage(err).replace(/\.$/, '') });
      }
    }
    return not;
  }

  /** Look in one object; why it was not looked in whole, when it was not. */
  private async look(
    of: T,
    bounds: SliceBounds,
  ): Promise<Omit<NotLookedFor, 'objectApiName'> | undefined> {
    const { tally, progress } = of;
    const { objectApiName } = tally;
    const { meanwhile } = progress;
    if (!meanwhile) return { why: 'the run it resumes did not keep when it began' };
    if (this.org.halted()) return { why: STOPPED_FIRST };
    if (!(await this.dates(objectApiName))) {
      return { why: `the user reads no ${CREATED_DATE} on it`, undated: true };
    }
    const came = { records: 0, ids: [] as string[] };
    let isNew: ((id: string) => boolean) | undefined;
    let afterId: string | undefined;
    try {
      do {
        if (this.org.halted()) return { why: STOPPED_FIRST };
        const since = { ...bounds, createdSince: meanwhile.since };
        const within = { ...since, ...(afterId !== undefined ? { afterId } : {}) };
        const read = await this.late.among(
          objectApiName,
          (fields) => this.org.page(of, within, fields),
          async () => {
            const unread = (isNew ??= await this.newOnes(of));
            const { copies } = this;
            // Those the run left as it read them are told apart with those it did not read.
            return ({ Id }) => (copies ? !copies.holds(String(Id)) : unread(String(Id)));
          },
        );
        if (!this.notAllKept.has(objectApiName)) await this.toldApart(of, read.rows);
        const ids = read.rows.map((row) => String(row.Id)).filter((id) => isNew?.(id));
        came.records += ids.length;
        // One more than a resume tries again, so that it is not offered over a part of them.
        came.ids.push(...ids.slice(0, MAX_CHECKPOINT_REFUSED + 1 - came.ids.length));
        afterId = read.next;
      } while (afterId !== undefined);
    } finally {
      // Those found before the org stopped answering are left all the same.
      if (came.records > 0 && !this.notAllKept.has(objectApiName)) this.leave(of, came);
    }
    return came.records > 0 && this.notAllKept.has(objectApiName)
      ? { why: 'the run it resumes read more recent records than it keeps by Id' }
      : undefined;
  }

  /** Count which of the records the run leaves, those counted before among them, its own user created. */
  private async toldApart(of: T, left: Rows): Promise<void> {
    const own = await this.late.countOwn(of.tally, left);
    this.copies?.createdByRunUser(of, own);
  }

  /** Whether a record of an object is one no run read, nor counted. */
  private async newOnes(of: T): Promise<(id: string) => boolean> {
    if (this.copies) {
      await this.copies.of(of.tally).catch(() => {
        throw new Error('its snapshot could not be read again');
      });
      return this.copies.notYetLeft(of);
    }
    const read = this.read.get(of.tally.objectApiName);
    return (id) => !read?.has(idKey(id));
  }

  private leave(of: T, came: { records: number; ids: string[] }): void {
    const { tally, progress } = of;
    if (this.copies) {
      this.copies.leftMeanwhile(of, { ...came, ids: firstNamed(came.ids) });
      return;
    }
    tally.createdDuring = (tally.createdDuring ?? 0) + came.records;
    tally.createdDuringIds = firstNamed([...(tally.createdDuringIds ?? []), ...came.ids]);
    // By Id, as they lie behind where a resume reads on from.
    progress.refused.push(...came.ids);
    if (progress.meanwhile) this.hold(tally.objectApiName, progress.meanwhile, came.ids);
  }

  /** Whether the org dates the records of an object, and shows it the user. */
  private async dates(objectApiName: string): Promise<boolean> {
    return (await this.org.fields(objectApiName)).some(({ name }) => name === CREATED_DATE);
  }
}

const STOPPED_FIRST = 'the run was stopped first';

/** Whether a run before this one read some of an object. */
function begunBefore(progress: MaskingProgress): boolean {
  return (
    progress.done ||
    progress.afterId !== undefined ||
    progress.refused.length > 0 ||
    progress.unconfirmed !== undefined
  );
}

/**
 * The org's time {@link LOOKED_BACK_MS} before a run began.
 *
 * @param began - When it began, on this machine's clock, which is put on the
 *   org's by what the two say now; kept as it is where the org does not say.
 */
async function lookedForFrom(
  org: Pick<MeanwhileOrg<MaskedWork>, 'serverTime'>,
  began: number,
): Promise<string> {
  const machine = Date.now();
  const now = await org.serverTime().then(
    (time) => new Date(time as string).getTime(),
    () => Number.NaN,
  );
  const ahead = Number.isFinite(now) ? machine - now : 0;
  return lookedBackFrom(new Date(began - ahead).toISOString());
}

/**
 * What a masking's end says of the records created while it went that it had
 * read past, when it kept no value: those of one that did are said with its
 * snapshot. Then of the objects it could not look in. Empty when there is
 * nothing to say, and begun with a space.
 *
 * @param resumable - Whether a resume masks them: a new run does otherwise.
 */
export function createdMeanwhileSentence(
  work: readonly MaskedWork[],
  not: readonly NotLookedFor[],
  resumable: boolean,
): string {
  const left = work.filter(({ tally }) => (tally.createdDuring ?? 0) > 0);
  const records = left.reduce((sum, { tally }) => sum + (tally.createdDuring ?? 0), 0);
  const named = left.map(({ tally }) => `${tally.objectApiName} ${tally.createdDuring}`).join(', ');
  return (
    (records > 0
      ? ` ${records} record(s) were created while the run was under way, too late for it to mask ` +
        `them (${named}): they keep their values.${resumable ? '' : ' Run it again to mask them.'}`
      : '') +
    (not.length > 0
      ? ' The run could not check whether records were created in ' +
        `${not.map((o) => `${o.objectApiName} (${o.why})`).join(', ')} while it was under way. ` +
        'Any that were keep their values.' +
        (not.some((o) => !o.undated)
          ? ' Run it again to know: a new run goes over every record.'
          : '') +
        (not.some((o) => o.undated)
          ? ` Without ${CREATED_DATE}, no run can tell: mask it while nothing else writes to the org.`
          : '')
      : '')
  );
}
