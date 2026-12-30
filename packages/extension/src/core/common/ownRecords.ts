/**
 * The updates a run makes to the records it wrote, once they are in: a lookup
 * at a record that came after, the status of an order, the role the platform
 * gave a contact. Each value goes only where its record still holds what the
 * run left there (`fillWhereLeft`): someone may have opened it meanwhile, and
 * what they typed stays, counted by field and named, for the run to say.
 */

import type { ForgeLookupsOwed } from '@sandforge/shared';
import { ChangedBefore } from '../../modules/forge/changedBefore.js';
import { LookupsOwed } from '../../modules/forge/stages/lookupsOwed.js';
import { extractErrorMessage } from './extractErrorMessage.js';
import {
  FILLED_PER_CALL,
  fillWhereLeft,
  notSaidWhy,
  OrgToFill,
  whatIsLeftToFill,
  type RowToFill,
  type WhereLeft,
} from './fillWhereLeft.js';
import type { OrgClock } from './orgClock.js';
import type { SoqlQuery } from './platformRecords.js';
import { CHANGED_EACH_TIME_SENT, type WriteCondition } from './updateUnlessChanged.js';

/**
 * The rows one write may update by calls, each held to its read. Past them it
 * goes whole, the writer sending it as a Bulk API job, which takes no date:
 * ten reads and ten calls cost what a job does.
 */
export const HELD_AT_MOST = 10 * FILLED_PER_CALL;

/** What came of the update of a record, as the writers of the modules say it. */
export interface OwnRecordUpdated {
  id?: string;
  success: boolean;
  errors: string[];
  /** Set on the answer of a record nothing was sent of: each of its fields holds a value by now. */
  nothingLeft?: true;
  /** Those of its fields someone set since, which were left as they are. */
  kept?: readonly string[];
  /** Those left as they are though the run owes them: see `WHOSE_NOT_KNOWN`. */
  unsure?: readonly string[];
}

/** What the org took of `row`, an update answered `answer`; nothing when none of it went. */
export function takenOf<R extends RowToFill>(
  row: R,
  answer: Pick<OwnRecordUpdated, 'success' | 'nothingLeft' | 'kept' | 'unsure'> | undefined,
): R | undefined {
  if (!answer?.success || answer.nothingLeft) return undefined;
  const { kept = [], unsure = [] } = answer;
  if (kept.length + unsure.length === 0) return row;
  const left = new Set([...kept, ...unsure]);
  return Object.fromEntries(Object.entries(row).filter(([field]) => !left.has(field))) as R;
}

/** An answer as a writer gives it: what it says of a refusal stays as it is. */
export type UpdateAnswered = Omit<OwnRecordUpdated, 'errors'> & { errors: readonly string[] };

/** Sends one update of a run, held to `condition` where it can be, answered row by row. */
export type SendUpdate<A> = (
  rows: RowToFill[],
  condition: WriteCondition | undefined,
) => Promise<readonly A[]>;

/** See the module's comment: one for each run, which says at its end what it left. */
export class OwnRecords {
  /** The org, for a pass of the run that looks at its records itself: it tells {@link keep}. */
  readonly org: OrgToFill;
  private readonly setSince = new LookupsOwed();

  /**
   * @param query - Reads the org the run writes to.
   * @param clock - That org's: without its time, an update is held to its read alone.
   * @param user - The Id of the user the run writes as, asked once, for
   *   `before` to tell whose the last change of a record of the org's own is.
   * @param before - Keeps, for a removal of the run, those someone else had
   *   changed before it writes to them again.
   */
  constructor(
    query: SoqlQuery,
    clock: OrgClock,
    user?: () => Promise<string | undefined>,
    readonly before = new ChangedBefore(new Date()),
  ) {
    let asked: Promise<string | undefined> | undefined;
    this.org = new OrgToFill(query, clock, async (objectApiName, records, matched) => {
      if (matched !== true) return before.found(objectApiName, records);
      if (!before.withMatched) return;
      const writer = await (asked ??= user?.().catch(() => undefined));
      if (writer !== undefined) before.foundMatched(objectApiName, records, writer);
    });
  }

  /**
   * Update records of the run, the rows given left as they are: by calls of
   * {@link FILLED_PER_CALL}, or, past {@link HELD_AT_MOST}, in one write, each
   * looked at right before it goes.
   *
   * @returns An answer a row, in their order, none past the last one `send`
   *   answered. A record that holds a value of someone's is answered as taken,
   *   and told by {@link said}; one the org would not say of, as refused; and
   *   a field nobody can tell whose value it holds, beside the answer (`unsure`).
   * @throws What `send` threw.
   */
  async update(
    objectApiName: string,
    rows: readonly RowToFill[],
    send: SendUpdate<UpdateAnswered>,
    left: Pick<WhereLeft, 'asLeft' | 'matched' | 'heldThen'> = {},
  ): Promise<OwnRecordUpdated[]> {
    const copies = rows.map((row) => ({ ...row }));
    const answers = new Map<RowToFill, UpdateAnswered>();
    const keptOf = new Map<RowToFill, string[]>();
    const unsureOf = new Map<RowToFill, string[]>();
    const not = (row: RowToFill, why: string): void => {
      answers.set(row, { id: String(row['Id']), success: false, errors: [why] });
    };
    const taken = (row: RowToFill): void => {
      answers.set(row, { id: String(row['Id']), success: true, errors: [], nothingLeft: true });
    };
    const call = {
      objectApiName,
      org: this.org,
      kept: (row: RowToFill, field: string) => {
        this.keep(objectApiName, { Id: row['Id'], [field]: true });
        keptOf.set(row, [...(keptOf.get(row) ?? []), field]);
      },
      unsure: (row: RowToFill, field: string) => {
        unsureOf.set(row, [...(unsureOf.get(row) ?? []), field]);
      },
      ...left,
    };
    // Dated with the second now under way, what the run just wrote would be read twice.
    if (copies.length > 0) await this.org.clock.pastNowOnce();
    if (copies.length > HELD_AT_MOST) {
      const { toSend, nothingLeft, unread, why } = await whatIsLeftToFill({
        ...call,
        rows: copies,
      });
      nothingLeft.forEach(taken);
      for (const row of unread) not(row, notSaidWhy(extractErrorMessage(why)));
      const came = toSend.length > 0 ? await send(toSend, undefined) : [];
      came.forEach((answer, at) => answers.set(toSend[at], answer));
    }
    for (let at = 0; copies.length <= HELD_AT_MOST && at < copies.length; at += FILLED_PER_CALL) {
      const these = copies.slice(at, at + FILLED_PER_CALL);
      const came = await fillWhereLeft({
        ...call,
        rows: these,
        send: (some, condition) => send([...some], condition),
      });
      for (const [row, of] of came) {
        if ('failed' in of) throw of.failed;
        if ('theirs' in of) taken(row);
        else if ('unread' in of) not(row, notSaidWhy(extractErrorMessage(of.unread)));
        else if ('changing' in of) not(row, CHANGED_EACH_TIME_SENT);
        else if (of.answer !== undefined) answers.set(row, of.answer);
      }
      if (these.some((row) => !answers.has(row))) break;
    }
    let answered = copies.length;
    while (answered > 0 && !answers.has(copies[answered - 1])) answered--;
    return copies.slice(0, answered).map((row) => {
      const [kept, unsure] = [keptOf.get(row), unsureOf.get(row)];
      const answer = answers.get(row) ?? { success: false, errors: ['The org gave no answer.'] };
      return {
        ...answer,
        errors: [...answer.errors],
        ...(kept ? { kept } : {}),
        ...(unsure ? { unsure } : {}),
      };
    });
  }

  /** Note the fields of `update` as set by someone since, and left as they are. */
  keep(objectApiName: string, update: RowToFill): void {
    this.setSince.add(objectApiName, update);
  }

  /** What the run says of them in its result: the records of each field, the first named; nothing when there are none. */
  said(): { valuesSetSince?: ForgeLookupsOwed[] } {
    return this.setSince.count > 0 ? { valuesSetSince: this.setSince.list() } : {};
  }
}
