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
  relationsOfSoql,
  RelationsUpdateStopped,
  type DirectRelationsSaid,
  type RelationAnswer,
  type RelationRow,
} from '../../core/common/directRelations.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  ACCOUNT_CONTACT_RELATION,
  CONTACT_FIELD,
  type SoqlQuery,
} from '../../core/common/platformRecords.js';
import type { RolesWrittenByThePlatform, SeedPlatformRolesDeps } from './seedPlatformRoles.js';

/** Records per update call. */
const UPDATE_CHUNK = 200;

/** The words of a relation object's result when the org's own could not be read. */
export function relationsNotLookedUpNote(why: string): string {
  return (
    'The relations the org holds already of these contacts were not looked up, so written as ' +
    `generated: the one of a contact with its own account is refused as a duplicate. ${why}`
  );
}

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

  constructor(private readonly deps: SeedPlatformRolesDeps) {}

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
    try {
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
        update: (updates) => this.update(updates),
      }),
    );
    return new Map([...linked].map(([at, id]) => [at, { Id: id }]));
  }

  /** The update of relations, each by its id, answered in order. */
  private async update(records: readonly Record<string, unknown>[]): Promise<RelationAnswer[]> {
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
        answered = await update(orgId, ACCOUNT_CONTACT_RELATION, chunk);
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
    const { linked, leftAsHeld, said, unread } = this;
    const without = said?.without;
    return {
      linkedIds: [...this.linkedIds],
      ...(linked > 0
        ? {
            writtenByThePlatform: {
              records: linked,
              given: said?.given ?? 0,
              ...(said?.refusal !== undefined ? { refusal: said.refusal } : {}),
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
