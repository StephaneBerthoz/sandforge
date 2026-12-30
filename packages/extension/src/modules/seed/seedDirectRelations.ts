/**
 * The relation the platform makes of each contact a seed inserts with its
 * account, and the relation the seed generated for the same two.
 *
 * In an org with Contacts to Multiple Accounts, a contact taken with its
 * account gets the direct relation of the two (`AccountContactRelation`), and
 * the org refuses a second one: "This contact already has a relationship with
 * this account". A relation the seed generated for them, sent, was counted as
 * failed, and the role generated for it was lost. It is linked to the
 * platform's instead, as a role is to the one the platform writes with its
 * opportunity (`SeedPlatformRoles`), given by an update the fields generated
 * for it, and never sent.
 *
 * One the org holds already of a contact the run did not create, whichever
 * its account, is linked too, and left as it is: a seed changes no record it
 * found.
 *
 * Two the seed generated for the same contact and account are one relation to
 * the org as well: the first is written, or linked, and the others are linked
 * to it (`writeEachOnce`).
 */

import {
  ACCOUNT_FIELD,
  directRelationsOfContacts,
  directRelationsSum,
  findDirectRelations,
  givenFieldsOf,
  giveRelationsOfItsContacts,
  idKey,
  isFilled,
  pairOf,
  relationsOfSoql,
  RelationsUpdateStopped,
  type DirectRelationsSaid,
  type RelationAnswer,
  type RelationRow,
} from '../../core/common/directRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { monotonicNow } from '../../core/common/monotonic.js';
import { OrgClock } from '../../core/common/orgClock.js';
import {
  ACCOUNT_CONTACT_RELATION,
  CONTACT_FIELD,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import type { WriteCondition } from '../../core/common/updateUnlessChanged.js';
import type { InsertedRow } from './SeedOrchestrator.js';
import type { RolesWrittenByThePlatform, SeedPlatformRolesDeps } from './seedPlatformRoles.js';
import { keepWhatASliceWrote, type SentAgain } from './sendRefusedRowsAgain.js';

/** Records per update call. */
const UPDATE_CHUNK = 200;

/** The words of a relation object's result when the org's own could not be read. */
export function relationsNotLookedUpNote(why: string): string {
  return (
    'The relations the org holds already of these contacts were not looked up, so written as ' +
    `generated: the one of a contact with its own account is refused as a duplicate. ${why}`
  );
}

/** The words of the relations generated for a contact and an account another one of the run joins. */
export function linkedToAnotherNote(relations: number): string {
  return (
    `${relations} relation(s) generated for a contact and an account another one joins already, ` +
    'linked to that one and not written: an org keeps one relation of the two, and the fields ' +
    `generated for ${relations === 1 ? 'it' : 'them'} go nowhere.`
  );
}

/**
 * The writes of a slice that send one relation of each contact and account
 * still without one. What the org refused as many of goes together in one
 * more: a rule that refuses them all would have each sent in a call of its own.
 */
const WRITES_ONE_OF_EACH = 3;

/** How the org's refusal of a second relation of a contact and an account begins. */
const SECOND_OF_THE_TWO = 'DUPLICATE_VALUE';

/** What a relation written is answered when the insert did not say the id of each of its rows. */
const ID_NOT_SAID: InsertedRow = { id: '', unmatched: true };

/** The records {@link ownValuesKeptNote} is said of, one and several. */
export interface WrittenToSince {
  one: string;
  several: string;
}

/** The words of an object's result on the records whose own values stay, `fields` of theirs. */
export function ownValuesKeptNote(
  records: number,
  fields: readonly string[],
  to: WrittenToSince,
): string {
  const one = records === 1;
  return (
    `${records} of them left with ${one ? 'its' : 'their'} own value of ${fields.join(', ')}: ` +
    `someone has written to ${one ? to.one : to.several}.`
  );
}

/** The relations of contacts with their accounts someone wrote to. */
const RELATIONS_WRITTEN_TO: WrittenToSince = {
  one: 'the relation since the run made the contact',
  several: 'the relations since the run made the contact',
};

/** The run's relations of contacts with accounts the org held as they were about to go. */
export class SeedDirectRelations {
  /** The contacts the run created, by key; read off its ids at the first relations. */
  private created: ReadonlySet<string> | undefined;
  /** The org's records the relations were linked to. */
  private readonly linkedIds = new Set<string>();
  private linked = 0;
  /** Of them, those of a contact the run did not create, left as they are. */
  private leftAsHeld = 0;
  private said: DirectRelationsSaid | undefined;
  /** Why the org's relations were not read, once said. */
  private unread: string | undefined;
  /** What the org answered for the relation of each contact and account the run joined. */
  private readonly joined = new Map<string, InsertedRow>();
  /** The relations generated for two that another one of the run joins. */
  private again = 0;

  /** The target's clock, which their updates are held to what was read of them by. */
  private readonly clock: OrgClock;

  constructor(private readonly deps: SeedPlatformRolesDeps) {
    this.clock = deps.clock ?? new OrgClock({});
  }

  /**
   * Write a slice of relations, each contact and account once: the org
   * refuses a second relation of the two, which was counted as failed, and
   * an update of the platform's own names it once. One generated for two that
   * a relation of the run joins already, in this slice or before it, is
   * answered with that one's id, its fields not written. It goes when the org
   * refused the first: nothing is counted that was not sent. Past
   * {@link WRITES_ONE_OF_EACH} writes, all that are left go in one, of which
   * the org takes one of the two at most.
   *
   * @param write - Links and sends relations, of distinct contacts and
   *   accounts but in the last call.
   */
  async writeEachOnce(
    records: Record<string, unknown>[],
    write: (rows: Record<string, unknown>[]) => Promise<SentAgain>,
  ): Promise<SentAgain> {
    const kept: SentAgain = { result: { successIds: [], errors: [] }, unsent: [] };
    const rows = new Array<InsertedRow>(records.length);
    let answeredByRow = true;
    let left = records.map((record, at) => ({ at, record, pair: pairOf(record) }));
    for (let turn = 0; ; turn++) {
      const pairs = new Set<string>();
      const going: typeof left = [];
      const waiting: typeof left = [];
      for (const row of left) {
        const first = row.pair === undefined ? undefined : this.joined.get(row.pair);
        if (first) {
          rows[row.at] = first;
          this.again++;
        } else if (turn < WRITES_ONE_OF_EACH && row.pair !== undefined && pairs.has(row.pair)) {
          waiting.push(row);
        } else {
          going.push(row);
          if (row.pair !== undefined) pairs.add(row.pair);
        }
      }
      if (turn > 0 && going.length > 0 && this.deps.stopped()) kept.result.stopped = true;
      // A slice of no record is sent all the same, as every object's is.
      if (kept.result.stopped || (going.length === 0 && (turn > 0 || records.length > 0))) break;
      const answer = await write(going.map(({ record }) => record));
      const sent = turn < WRITES_ONE_OF_EACH ? answer : this.withTheSecondsLinked(going, answer);
      keepWhatASliceWrote(kept, sent);
      if (sent.result.stopped) kept.result.stopped = true;
      const answered = sent.result.rows;
      if (!answered) answeredByRow = false;
      const allTaken = sent.result.errors.length === 0 && !sent.result.stopped;
      going.forEach(({ at, pair }, i) => {
        const row = answered?.[i];
        if (row) rows[at] = row;
        if (pair === undefined) return;
        if (row?.id && (allTaken || !row.unmatched)) this.joined.set(pair, row);
        else if (!answered && allTaken) this.joined.set(pair, ID_NOT_SAID);
      });
      left = waiting;
    }
    return answeredByRow ? { ...kept, result: { ...kept.result, rows } } : kept;
  }

  /**
   * What a write that sent several relations of one contact and account
   * answered, those the org refused as a second one of the two linked to the
   * one it took, as those never sent are.
   */
  private withTheSecondsLinked(
    going: ReadonlyArray<{ pair: string | undefined }>,
    sent: SentAgain,
  ): SentAgain {
    const { rows, stopped } = sent.result;
    if (stopped || rows?.length !== going.length) return sent;
    const taken = new Map<string, InsertedRow>();
    rows.forEach((row, i) => {
      const { pair } = going[i];
      if (pair !== undefined && row.id && !row.unmatched && !taken.has(pair)) taken.set(pair, row);
    });
    const linked = rows.map((row, i) => {
      const { pair } = going[i];
      const second = !row.id && !row.unmatched && row.error?.startsWith(SECOND_OF_THE_TWO);
      return (second && pair !== undefined ? taken.get(pair) : undefined) ?? row;
    });
    this.again += linked.filter((row, i) => row !== rows[i]).length;
    const errors = linked.flatMap((row) => (row.id ? [] : [row.error ?? 'Unknown insert error']));
    return { ...sent, result: { ...sent.result, errors, rows: linked } };
  }

  /**
   * Of a slice of relations about to be inserted, each the org holds already
   * of the same contact and account, by its index, with the org's record.
   * Those of a contact the run created are given the fields generated for
   * them. None when the target could not be read: the relations go as
   * generated, and the result says why.
   *
   * @param contacts - The ids of the contacts the run created.
   */
  async link(
    records: readonly Record<string, unknown>[],
    contacts: readonly string[],
  ): Promise<Map<number, Readonly<Record<string, unknown>>>> {
    if (records.length === 0) return new Map();
    const read = this.deps.readTarget;
    if (!read) {
      this.unread ??= 'This run cannot read the target.';
      return new Map();
    }
    const created = (this.created ??= new Set(contacts.map(idKey)));
    // A field generated empty is none the seed has anything to give of.
    const rows = records.map((record, at): RelationRow => ({
      at,
      payload: Object.fromEntries(Object.entries(record).filter(([, value]) => isFilled(value))),
    }));
    const fields = givenFieldsOf(rows, null);
    const others = new Map<number, string>();
    let found: Awaited<ReturnType<typeof findDirectRelations>>;
    let began: number;
    try {
      if (rows.some(({ payload }) => created.has(idKey(payload[CONTACT_FIELD])))) {
        await this.clock.pastNowOnce();
      }
      began = monotonicNow();
      found = await findDirectRelations({
        rows,
        others,
        fields,
        contactOf: (contact) => ({ created: created.has(idKey(contact)) }),
        query: read,
      });
    } catch (err: unknown) {
      this.unread ??= extractErrorMessage(err);
      return new Map();
    }
    const linked = new Map([
      ...others,
      ...[...found].map(([at, relation]) => [at, String(relation.id)] as const),
    ]);
    if (linked.size === 0) return new Map();
    this.linked += linked.size;
    this.leftAsHeld +=
      others.size + [...found.values()].filter((relation) => !relation.ofItsContact).length;
    for (const id of linked.values()) this.linkedIds.add(id);
    this.said = directRelationsSum(
      this.said,
      await giveRelationsOfItsContacts({
        rows,
        found,
        fields,
        heldTo: { query: read, clock: this.clock, began },
        update: (updates, condition) => this.update(updates, condition),
      }),
    );
    return new Map([...linked].map(([at, id]) => [at, { Id: id }]));
  }

  /** The update of relations, each by its id, answered in order. */
  private async update(
    records: readonly Record<string, unknown>[],
    condition?: WriteCondition,
  ): Promise<RelationAnswer[]> {
    const { update, stopped, orgId } = this.deps;
    if (!update) throw new Error('This run cannot update the target.');
    const answers: RelationAnswer[] = [];
    for (let i = 0; i < records.length; i += UPDATE_CHUNK) {
      if (stopped()) {
        throw new RelationsUpdateStopped(
          'The run was stopped before they were given them.',
          answers,
        );
      }
      const chunk = records
        .slice(i, i + UPDATE_CHUNK)
        .map((record) => ({ ...record, Id: String(record['Id']) }));
      let answered;
      try {
        answered = condition
          ? await update(orgId, ACCOUNT_CONTACT_RELATION, chunk, condition)
          : await update(orgId, ACCOUNT_CONTACT_RELATION, chunk);
      } catch (err: unknown) {
        throw new RelationsUpdateStopped(extractErrorMessage(err), answers);
      }
      chunk.forEach((_, at) => {
        const answer = answered[at];
        answers.push({
          success: answer?.success === true,
          errors: answer?.success ? [] : [answer?.error ?? 'The org gave no answer for it.'],
          ...(answer?.errorDetails ? { errorDetails: answer.errorDetails } : {}),
        });
      });
    }
    return answers;
  }

  /** What the relations' result says of those linked: see `SeedPlatformRoles.resultOf`. */
  result(): {
    linkedIds: readonly string[];
    writtenByThePlatform?: RolesWrittenByThePlatform;
    notes: string[];
  } {
    const { leftAsHeld, again, said, unread } = this;
    const linked = this.linked + again;
    const { without, kept } = said ?? {};
    return {
      linkedIds: [...this.linkedIds],
      ...(linked > 0
        ? {
            writtenByThePlatform: {
              records: linked,
              given: said?.given ?? 0,
              ...(said?.refusal !== undefined ? { refusal: said.refusal } : {}),
              ...(again > 0 ? { toAnotherOfTheRun: again } : {}),
            },
          }
        : {}),
      notes: [
        ...(leftAsHeld > 0
          ? [
              `${leftAsHeld} of them left as ${leftAsHeld === 1 ? 'it is' : 'they are'}: the org ` +
                `held ${leftAsHeld === 1 ? 'its contact' : 'their contacts'} before the run.`,
            ]
          : []),
        ...(kept ? [ownValuesKeptNote(kept.records, kept.fields, RELATIONS_WRITTEN_TO)] : []),
        ...(again > 0 ? [linkedToAnotherNote(again)] : []),
        ...(without
          ? [
              `${without.records} of them given without ${without.fields.join(', ')}, which the ` +
                `org refused (${without.refusal}).`,
            ]
          : []),
        ...(unread !== undefined ? [relationsNotLookedUpNote(unread)] : []),
      ],
    };
  }
}

/**
 * What a dry run answers the read of the relations with, in place of the
 * target it wrote no contact to: the relation the platform makes of each
 * contact the dry run planned with an account, and, for a contact the target
 * holds, the relations it holds.
 *
 * @param target - Reads the target; a dry run writes nothing to it.
 */
export function relationsOfADryRun(target: SoqlQuery | undefined): {
  inserted(records: readonly Record<string, unknown>[], ids: readonly string[]): void;
  /** The answer to `soql`, or undefined when it is not a read of relations. */
  read(soql: string): Promise<Array<Record<string, unknown>>> | undefined;
} {
  /** The account each planned contact went in with, by its id. */
  const accountOf = new Map<string, unknown>();
  let relations = 0;
  const answer = async (fields: string[], contacts: string[]) => {
    const held = contacts.filter((contact) => !accountOf.has(contact));
    return [
      ...contacts.flatMap((contact) => {
        const account = accountOf.get(contact);
        if (!isFilled(account)) return [];
        return [
          {
            ...Object.fromEntries(fields.map((field) => [field, null])),
            Id: `dry-relation-${relations++}`,
            [ACCOUNT_FIELD]: account,
            [CONTACT_FIELD]: contact,
            IsDirect: true,
            ...(fields.includes('IsActive') ? { IsActive: true } : {}),
          },
        ];
      }),
      ...(target && held.length > 0
        ? await directRelationsOfContacts(target, held, fields, true)
        : []),
    ];
  };
  return {
    inserted(records, ids) {
      records.forEach((record, i) => {
        if (ids[i] !== undefined) accountOf.set(ids[i], record[ACCOUNT_FIELD]);
      });
    },
    read(soql) {
      const asked = relationsOfSoql(soql);
      return asked && answer(asked.fields, asked.contacts);
    },
  };
}
