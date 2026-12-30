/**
 * The relations the platform makes of a clone's contacts with their accounts,
 * given the source's fields they lack.
 *
 * A clone links the source's relation of a contact with its own account to
 * the one the target holds of them (`core/common/directRelations.ts`), and
 * inserts none. The platform makes that one active and with no role: linked
 * and left so, run for real, the copy of a "Decision Maker" had no role, that
 * of a former employee was active, and the run said it had succeeded.
 *
 * One for a run, shared by the nodes and the pages it writes: what it gave,
 * what the relations kept and what the target refused are summed here, for
 * the object's line and the run's summary.
 */

import type {
  ForgeDirectRelations,
  ForgeRelationFilled,
  ForgeRelationWrites,
} from '@sandforge/shared';
import {
  ACCOUNT_FIELD,
  directRelationsLines,
  directRelationsOfContacts,
  directRelationsSum,
  findDirectRelations,
  fixedFieldsOf,
  giveRelationsTheirFields,
  givenFieldsOf,
  idKey,
  LAST_WRITE,
  RelationsUpdateStopped,
  relationsGiven,
  relationWritesOf,
  relationWritesSum,
  type ContactOfTheRun,
  type DirectRelation,
  type DirectRelationsSaid,
  type RelationFields,
  type RelationRow,
} from '../../../core/common/directRelations.js';
import { monotonicNow } from '../../../core/common/monotonic.js';
import { OrgClock } from '../../../core/common/orgClock.js';
import {
  ACCOUNT_CONTACT_RELATION,
  CONTACT_FIELD,
  directAccountContactRelations,
} from '../../../core/common/platformRecords.js';
import { CURRENCY_FIELD } from '../../../core/common/recordCurrencies.js';
import { currencyOfNewRelations } from '../../../core/common/relationCurrency.js';
import type { ForgeExecutorDeps } from '../ForgeExecutor.js';
import type { PrivateContacts } from '../privateContacts.js';
import type { ContactPointNeutralizer } from './ContactPointNeutralizer.js';
import type { CleanedRecord } from './RecordCleaner.js';
import { RelationUpdates, type RelationUpdatesThrough } from './RelationUpdates.js';
import { refusedForALock } from './UpdateResends.js';

/**
 * The relations of contacts the target held whose fields given are kept in
 * the run's summary: past it they are read from its journal, as its ids are.
 */
export const RELATIONS_FILLED_KEPT = 50_000;

/** Why a relation keeps its own value of a field. */
const KEEPS_ITS_OWN =
  'only what it held empty is given to a relation the run did not just make, or that someone has written to since';

/** Why a relation the target's answer leaves out is said not updated. */
const NO_ANSWER = 'No result returned for the relation update';

/** What a write of relations hands over: see `WriteNodeInput`. */
export interface RelationsToLink {
  targetOrgId: string;
  /** The relations as the write would send them, their lookups at the target's records. */
  records: readonly Record<string, unknown>[];
  /** The same, as read from the source, index-aligned. */
  sources: ReadonlyArray<Record<string, unknown> | undefined>;
  /** What the run wrote of a contact, by its source id. */
  contactOf: (sourceId: string) => ContactOfTheRun | undefined;
  /**
   * The target's record the source id of a relation is linked to already, by
   * the run this one retries: kept where the target holds no direct relation
   * of the two any more, the contact having been given another account since.
   */
  linkedTo?: (sourceId: string) => string | undefined;
  /** Whether the run was cancelled: asked before each update. */
  stopped?: () => boolean;
  /**
   * Told, before the update goes, which fields it fills of the relations of
   * contacts the target held: what a removal of the run empties again.
   */
  onFilled?: (filled: readonly ForgeRelationFilled[]) => void;
  /** Told, once the target answered, which of those fields it refused. */
  onNotFilled?: (refused: ReadonlyArray<Pick<ForgeRelationFilled, 'id' | 'fields'>>) => void;
  /** Told when the target dated the updates it took without a field it refused, all those so far. */
  onGivenShort?: (writes: ForgeRelationWrites) => void;
  /** Told each relation that took an update, by its index, and what of it was sent last. */
  onGiven?: (at: number, sent: Readonly<Record<string, unknown>>) => void;
}

/** What a simulation knows of the contact a relation names. */
export type SimulatedContact =
  /** The run would create it with its account: the platform makes the relation then. */
  | 'withTheRun'
  /** The target holds it, under this id, and the relation is the one with its own account. */
  | { id: string }
  /**
   * The target holds both it and the account the relation names, under these
   * ids: whether it holds a relation of the two is read there.
   */
  | {
      id: string;
      account: string;
      /** Whether the run writes the contact, and with it the account it is directly related to. */
      written: boolean;
    };

/** The relations a run links to the platform's, summed: see the module's header. */
export class DirectRelations {
  private readonly updates: RelationUpdates;
  private sum: DirectRelationsSaid = { records: 0, given: 0 };
  /** Of a simulation: the fields an update would give, and to how many relations. */
  private readonly would = { records: 0, fields: new Set<string>() };
  private readonly filled: ForgeRelationFilled[] = [];
  private filledCount = 0;
  /** When the relations given without a field the target refused took the others. */
  private givenShort?: ForgeRelationWrites;
  /** The same, of the runs this one retries: those relations are the run's still. */
  private earlierWrites: readonly ForgeRelationWrites[] = [];
  /** What of it an object's line said already. */
  private said: DirectRelationsSaid = { records: 0, given: 0 };
  private wouldSaid = 0;
  /** The target's fields of a relation, described once a run. */
  private fields?: RelationFields;
  /** The target's clock, asked once a run that gives relations their fields. */
  private clock?: OrgClock;
  /** Of a simulation: the currency the platform will make the relations in, asked once a run. */
  private currency?: { readonly of: string | undefined };

  constructor(
    private readonly deps: Partial<
      Pick<
        ForgeExecutorDeps,
        'queryRecords' | 'updateRecords' | 'describeFields' | 'orgTime' | 'runningUser'
      >
    >,
    /** What its updates go through, the run's own. */
    through?: RelationUpdatesThrough,
  ) {
    this.updates = new RelationUpdates(through);
  }

  /** Take what the runs this one retries left of their relations: see `RunRetried.relationsGivenShort`. */
  goOnFrom(retried: { relationsGivenShort?: readonly ForgeRelationWrites[] } | undefined): void {
    this.earlierWrites = retried?.relationsGivenShort ?? [];
  }

  /** The fields the target takes of a relation, as its describe says; nothing when it would not say. */
  private async fieldsOfTheTarget(targetOrgId: string): Promise<RelationFields | null> {
    if (this.fields) return this.fields;
    const described = await this.deps
      .describeFields?.(targetOrgId, ACCOUNT_CONTACT_RELATION)
      .catch(() => undefined);
    if (!described) return null;
    this.fields = {
      creatable: new Set(described.filter((f) => f.createable).map((f) => f.name)),
      updatable: new Set(described.filter((f) => f.updateable !== false).map((f) => f.name)),
    };
    return this.fields;
  }

  /** In a simulation, the currency the platform will make the relations in, when one is to give. */
  private async currencyOfThoseMade(
    targetOrgId: string,
    fields: readonly string[],
  ): Promise<Pick<DirectRelation, 'currency'>> {
    if (!fields.includes(CURRENCY_FIELD)) return {};
    const { queryRecords, runningUser } = this.deps;
    this.currency ??= {
      of: await currencyOfNewRelations({
        fields,
        ...(runningUser ? { runningUser: () => runningUser(targetOrgId) } : {}),
        ...(queryRecords
          ? {
              query: (soql: string): Promise<Record<string, unknown>[]> =>
                queryRecords(targetOrgId, soql),
            }
          : {}),
      }),
    };
    return this.currency.of !== undefined ? { currency: this.currency.of } : {};
  }

  /**
   * Of the relations about to be written, the target's record each is linked
   * to, by its index: those the target holds as the direct relation of the
   * same contact and account, once they were given what they lack; and those
   * it holds of a contact it held before with another account, as they are,
   * as any record the target refuses a second of is linked.
   *
   * Given before they are linked: a run killed in between finds them again as
   * it is taken up, and gives them what is left. A cancel that came first
   * leaves out those not given yet, which the run taken up gives; the call
   * they would go in is the one the cancel stops.
   */
  async link(input: RelationsToLink): Promise<Map<number, string>> {
    const { targetOrgId, records, sources, contactOf, linkedTo, stopped } = input;
    const { onFilled, onNotFilled, onGivenShort, onGiven } = input;
    const { queryRecords, updateRecords } = this.deps;
    if (!queryRecords || records.length === 0) return new Map();
    const query = (soql: string): Promise<Record<string, unknown>[]> =>
      queryRecords(targetOrgId, soql);
    if (!updateRecords) return directAccountContactRelations(query, records);
    const target = await this.fieldsOfTheTarget(targetOrgId);
    const rows = records.map((payload, at): RelationRow => ({ at, payload }));
    const fields = givenFieldsOf(rows, target);
    const fixedFields = fixedFieldsOf(rows, target);
    const contactAt = (_: string, at: number): ContactOfTheRun | undefined => {
      const contact = sources[at]?.[CONTACT_FIELD];
      return typeof contact === 'string' ? contactOf(contact) : undefined;
    };
    const others = new Map<number, string>();
    const { orgTime } = this.deps;
    this.clock ??= new OrgClock(orgTime ? { serverTime: () => orgTime(targetOrgId) } : {});
    if (rows.some(({ at }) => contactAt('', at)?.created === true)) await this.clock.pastNowOnce();
    const began = monotonicNow();
    const found = await findDirectRelations({
      rows,
      fields: [...fields, ...fixedFields, ...LAST_WRITE],
      contactOf: contactAt,
      query,
      ownWrites: this.earlierWrites,
      others,
    });
    /** The relations of contacts the target held before the run, as they were read. */
    const heldBefore = new Map(
      [...found].flatMap(([at, { id, held = {} }]) =>
        id !== undefined && contactAt('', at)?.created !== true ? [[id, held] as const] : [],
      ),
    );
    const waiting = new Set<string>();
    /** The times the updates went: past the first, without what the target refused. */
    let rounds = 0;
    /** What the updates fill of the relations of contacts the target held, as told before they went. */
    let told: ForgeRelationFilled[] = [];
    /** The fields each relation may hold of the last update of it that went: none the target refused. */
    const mayHold = new Map<unknown, readonly string[]>();
    /** The relations that took an update without it, in the order they did. */
    const short: string[] = [];
    const said = await giveRelationsTheirFields({
      rows,
      found,
      fields,
      fixedFields,
      ...(onGiven ? { wrote: ({ at }, sent) => onGiven(at, sent) } : {}),
      beforeUpdate: (sent) => {
        for (const { Id, ...fields } of sent) {
          waiting.add(String(Id));
          mayHold.set(Id, Object.keys(fields));
        }
        // Told once, as they first go.
        if (++rounds > 1) return;
        const filled = sent.flatMap((record): ForgeRelationFilled[] => {
          const id = String(record['Id']);
          const held = heldBefore.get(id);
          if (!held) return [];
          const [at, by] = LAST_WRITE.map((field) => held[field]);
          return [
            {
              id,
              fields: Object.keys(record).filter((field) => field !== 'Id'),
              ...(typeof at === 'string' && typeof by === 'string' ? { found: { at, by } } : {}),
            },
          ];
        });
        if (filled.length === 0) return;
        onFilled?.(filled);
        told = filled;
      },
      heldTo: { query, clock: this.clock, began },
      update: async (sent, condition) => {
        const { answers, stoppedBy } = await this.updates.send(updateRecords, targetOrgId, sent, {
          ...(rounds > 1 ? { why: 'fields' as const } : {}),
          stopped: () => stopped?.() === true,
          ...(condition ? { condition } : {}),
        });
        sent.forEach(({ Id }, at) => {
          const answer = answers[at];
          if (rounds > 1 && answer?.success) short.push(String(Id));
          // Of an update a stop cut short, one refused may still be taken: it was to go again.
          if (answer?.success || (answer && stoppedBy === undefined)) waiting.delete(String(Id));
          // Only for a lock, though: refused for anything else, it holds nothing of the update.
          if (answer && !answer.success && (stoppedBy === undefined || !refusedForALock(answer))) {
            mayHold.set(Id, []);
          }
        });
        const came = answers.filter((answer) => answer !== undefined);
        if (stoppedBy !== undefined || came.length < sent.length) {
          throw new RelationsUpdateStopped(stoppedBy ?? NO_ANSWER, answers);
        }
        return came;
      },
    });
    const refused = told.flatMap(({ id, fields }) => {
      const out = fields.filter((name) => !mayHold.get(id)?.includes(name));
      return out.length > 0 ? [{ id, fields: out }] : [];
    });
    if (refused.length > 0) onNotFilled?.(refused);
    this.countFilled(told, mayHold);
    const writes = await relationWritesOf(query, short);
    if (writes) {
      this.givenShort = relationWritesSum(this.givenShort, writes);
      onGivenShort?.(this.givenShort);
    }
    const leftToTheNextPart = stopped?.() === true ? waiting : new Set<string>();
    const linked = new Map<number, string>();
    for (const [at, { id }] of found) {
      if (id !== undefined && !leftToTheNextPart.has(id)) linked.set(at, id);
    }
    sources.forEach((source, at) => {
      const before = found.has(at)
        ? undefined
        : (linkedTo?.(String(source?.['Id'])) ?? others.get(at));
      if (before !== undefined) linked.set(at, before);
    });
    const { refusal, ...settled } = said;
    this.sum = directRelationsSum(this.sum, {
      ...settled,
      records: found.size - leftToTheNextPart.size,
      ...(refusal !== undefined && leftToTheNextPart.size === 0 ? { refusal } : {}),
    });
    return linked;
  }

  /** Count, of the relations an update was to fill, those that may hold what it gave them. */
  private countFilled(
    told: readonly ForgeRelationFilled[],
    mayHold: ReadonlyMap<unknown, readonly string[]>,
  ): void {
    for (const relation of told) {
      const fields = relation.fields.filter((name) => mayHold.get(relation.id)?.includes(name));
      if (fields.length === 0) continue;
      this.filledCount++;
      if (this.filled.length < RELATIONS_FILLED_KEPT) this.filled.push({ ...relation, fields });
    }
  }

  /**
   * {@link simulate} for a round of the node being simulated: none for any
   * other object than the relations.
   */
  async simulated(
    node: { readonly objectApiName: string },
    round: {
      records: readonly Record<string, unknown>[];
      cleaned: ReadonlyArray<Pick<CleanedRecord, 'source' | 'cleaned'>>;
    },
    run: Parameters<PrivateContacts['simulatedContacts']>[1] & {
      targetOrgId: string;
      contactPoints: Pick<ContactPointNeutralizer, 'wrote'> | null;
      privateContacts: Pick<PrivateContacts, 'simulatedContacts'>;
    },
  ): Promise<ReadonlyMap<number, 'withTheRun' | 'held'> | undefined> {
    if (node.objectApiName !== ACCOUNT_CONTACT_RELATION) return undefined;
    const sources = round.cleaned.map(({ source }) => source);
    const linked = await this.simulate({
      targetOrgId: run.targetOrgId,
      records: round.records,
      contacts: await run.privateContacts.simulatedContacts(sources, run),
      // Its emails and phones are among those a run would make unreachable.
      onGiven: (at, sent) =>
        run.contactPoints?.wrote(ACCOUNT_CONTACT_RELATION, round.cleaned[at].cleaned, { sent }),
    });
    // Linked by the run this one retries, whatever the target holds of it now.
    sources.forEach((source, at) => {
      if (!linked.has(at) && run.remapper.get(String(source['Id'])) !== undefined) {
        linked.set(at, 'held');
      }
    });
    return linked;
  }

  /**
   * Of a simulation, the relations a run would link rather than insert, by
   * index: those of contacts it would create with their account, and those of
   * contacts the target holds, read there with what they hold — with another
   * account, those it holds of the two, which the run links as they are. What
   * an update would give each is counted for the object's line; nothing is
   * written.
   *
   * @param input.contacts - What the simulation knows of the contact each
   *   relation names, by the relation's index (`PrivateContacts.simulatedContacts`).
   * @param input.onGiven - Told each relation an update would give a field, by
   *   its index, and what it would give.
   */
  async simulate(input: {
    targetOrgId: string;
    records: readonly Record<string, unknown>[];
    contacts: ReadonlyMap<number, SimulatedContact>;
    onGiven?: RelationsToLink['onGiven'];
  }): Promise<Map<number, 'withTheRun' | 'held'>> {
    const { targetOrgId, records, contacts, onGiven } = input;
    const linked = new Map<number, 'withTheRun' | 'held'>();
    const found = new Map<number, DirectRelation>();
    /** The rows of contacts the target holds, by the contact's id. */
    const held = new Map<string, number[]>();
    /** The account another relation of such a contact names, by the row's place. */
    const others = new Map<number, { account: string; written: boolean }>();
    for (const [at, contact] of contacts) {
      if (contact === 'withTheRun') linked.set(at, 'withTheRun');
      else {
        const id = idKey(contact.id);
        held.set(id, [...(held.get(id) ?? []), at]);
        if ('account' in contact) others.set(at, contact);
      }
    }
    const rows = records.map((payload, at): RelationRow => ({ at, payload }));
    const fields =
      linked.size + held.size > 0
        ? givenFieldsOf(rows, await this.fieldsOfTheTarget(targetOrgId))
        : [];
    const { queryRecords } = this.deps;
    if (linked.size > 0) {
      const currency = await this.currencyOfThoseMade(targetOrgId, fields);
      for (const at of linked.keys()) found.set(at, { ofItsContact: true, ...currency });
    }
    if (queryRecords && held.size > 0) {
      const query = (soql: string): Promise<Record<string, unknown>[]> =>
        queryRecords(targetOrgId, soql);
      const contactsHeld = [...held.keys()];
      const all = others.size > 0;
      for (const relation of await directRelationsOfContacts(query, contactsHeld, fields, all)) {
        const direct = relation['IsDirect'] !== false;
        for (const at of held.get(idKey(relation[CONTACT_FIELD])) ?? []) {
          const other = others.get(at);
          if (other) {
            if (idKey(other.account) !== idKey(relation[ACCOUNT_FIELD])) continue;
            // The run gives the contact another account first: whether the
            // target keeps this relation is its own to say.
            if (direct && other.written) continue;
          } else if (!direct) continue;
          linked.set(at, 'held');
          if (direct) {
            found.set(at, { id: String(relation['Id']), held: relation, ofItsContact: false });
          }
        }
      }
    }
    const { updates, kept } = relationsGiven(rows, found, fields);
    const told = new Set<string>();
    for (const [at, { id }] of onGiven ? found : []) {
      // Of two rows that name one relation, the first gives it its fields.
      if (id !== undefined && told.has(id)) continue;
      if (id !== undefined) told.add(id);
      const [update] = relationsGiven([rows[at]], found, fields).updates;
      if (update) onGiven?.(at, update);
    }
    this.sum = directRelationsSum(this.sum, {
      records: found.size,
      given: 0,
      ...(kept.records > 0 ? { kept } : {}),
    });
    this.would.records += updates.length;
    for (const update of updates) {
      for (const field of Object.keys(update)) if (field !== 'Id') this.would.fields.add(field);
    }
    return linked;
  }

  /** What the run did with them so far; nothing when it linked none. */
  private sofar(): DirectRelationsSaid | undefined {
    return this.sum.records === 0 ? undefined : this.sum;
  }

  /**
   * What an object's line says of its relations given the source's fields
   * since its last line said them: ", 2 of them given the source's fields
   * they lacked"; nothing when none was given, refused or kept.
   */
  note(objectApiName: string): string {
    if (objectApiName !== ACCOUNT_CONTACT_RELATION) return '';
    const now = this.sofar();
    if (!now) return '';
    const before = this.said;
    const would = this.would.records - this.wouldSaid;
    this.said = now;
    this.wouldSaid = this.would.records;
    const given = now.given - before.given;
    const without = (now.without?.records ?? 0) - (before.without?.records ?? 0);
    const kept = (now.kept?.records ?? 0) - (before.kept?.records ?? 0);
    const refused = now.refusal !== undefined && before.refusal === undefined;
    return [
      ...(would > 0
        ? [
            `${would} of the relations linked would be given the source's fields ` +
              `${would === 1 ? 'it lacks' : 'they lack'} (${[...this.would.fields].sort().join(', ')})`,
          ]
        : []),
      ...(given > 0
        ? [
            `${given} of the relations linked given the source's fields ` +
              `${given === 1 ? 'it' : 'they'} lacked`,
          ]
        : []),
      ...(without > 0 && now.without
        ? [
            `${without} linked without ${now.without.fields.join(', ')}, which the target ` +
              `refused (${now.without.refusal})`,
          ]
        : []),
      ...(refused ? [`the others left as the target holds them (${now.refusal ?? ''})`] : []),
      ...(kept > 0 && now.kept
        ? [
            `${kept} ${kept === 1 ? 'keeps its' : 'keep their'} own value of ` +
              `${now.kept.fields.join(', ')}, which the source holds another of`,
          ]
        : []),
    ]
      .map((said) => `, ${said}`)
      .join('');
  }

  /** What the run's summary says of them: nothing when none was linked. */
  summary(): { directRelations?: ForgeDirectRelations } {
    const said = this.sofar();
    if (!said) return {};
    return {
      directRelations: {
        ...said,
        ...(this.would.records > 0
          ? { wouldGive: { records: this.would.records, fields: [...this.would.fields].sort() } }
          : {}),
        ...(this.filledCount > 0
          ? { filled: { records: this.filledCount, relations: [...this.filled] } }
          : {}),
        ...(this.givenShort ? { givenShort: this.givenShort } : {}),
      },
    };
  }
}

/**
 * What a run's result keeps of them: none of the relations it filled once its
 * ids are in its journal, which names every one.
 */
export function directRelationsKept(run: {
  directRelations?: ForgeDirectRelations;
  remapInJournal?: true;
}): { directRelations?: ForgeDirectRelations } {
  const { directRelations, remapInJournal } = run;
  if (!directRelations) return {};
  const { filled } = directRelations;
  return {
    directRelations:
      remapInJournal && filled
        ? { ...directRelations, filled: { ...filled, relations: [] } }
        : directRelations,
  };
}

/** What a run says of the relations it linked: nothing when it had nothing to give any. */
export function forgeDirectRelationsWords(
  said: Omit<ForgeDirectRelations, 'filled'> | undefined,
): string[] {
  if (!said) return [];
  const { wouldGive } = said;
  if (wouldGive === undefined && said.given === 0 && !said.refusal && !said.without && !said.kept) {
    return [];
  }
  return wouldGive !== undefined
    ? [
        `${said.records} record(s) would be linked to the relation the platform makes of their ` +
          `contact with its account, not inserted; ${wouldGive.records} would be given the ` +
          `source's fields ${wouldGive.records === 1 ? 'it lacks' : 'they lack'} ` +
          `(${wouldGive.fields.join(', ')}).`,
        ...directRelationsLines({ ...said, given: 0 }, KEEPS_ITS_OWN).slice(1),
      ]
    : directRelationsLines(said, KEEPS_ITS_OWN);
}
