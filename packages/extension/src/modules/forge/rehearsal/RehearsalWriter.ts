import { canonicalRecordId } from '../../../core/common/existingRecordMatch.js';
import {
  ACCOUNT,
  ACTIVE_SPLIT_TYPES_SOQL,
  CONTACT,
  CONTACT_FIELD,
  OPPORTUNITY_CONTACT_ROLE,
  OPPORTUNITY_SPLIT,
  OPPORTUNITY_TEAM_MEMBER,
  PERSON_CONTACT_FIELD,
  TEAM_USER_FIELD,
  WRITTEN_BY_THE_PLATFORM,
  accountsOfPersonContactsSoql,
  asMadeWithItsOpportunity,
  contactRolesOfSoql,
  contactRolesSoql,
  opportunitiesOfOwnersSoql,
  opportunityOwnersSoql,
  opportunityTeamOfSoql,
  opportunityTeamSoql,
  personContactsSoql,
} from '../../../core/common/platformRecords.js';
import type { ForgeExecutorDeps, InsertResult, UpdateResult } from '../ForgeExecutor.js';
import type { WrittenWith } from './leftToThePlatform.js';
import { PlatformWrites } from './PlatformWrites.js';
import { plainStatementOf, withoutListed } from './plainStatements.js';

/** One row the run would create, as the executor handed it to its writer. */
export interface RehearsedRow {
  /** Where the run would create it among the rows it creates, from 0. */
  seq: number;
  objectApiName: string;
  /**
   * The row as the run would send it: read, cleaned, its picklists checked,
   * its contact points neutralized, the run's decisions applied. A lookup to a
   * record the run creates holds that record's placeholder id.
   */
  fields: Record<string, unknown>;
  /** The id the executor was handed for the record, standing for the one the run would create. */
  placeholderId: string;
}

/** One update the run would make after its inserts, as the executor handed it to its writer. */
export interface RehearsedUpdate {
  /** Where the run would send it among the updates it makes, from 0. */
  seq: number;
  objectApiName: string;
  /**
   * The record it updates: the placeholder of a row the run creates, or the
   * id of a record the target held, which a rehearsal never writes.
   */
  recordId: string;
  /** What it sets, without the id. A lookup to a record the run creates holds its placeholder. */
  fields: Record<string, unknown>;
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * What every placeholder carries after its key prefix: an instance `RH` and,
 * where a real id always holds `0`, a `Z`. No record of any org has an id of
 * this shape, so a placeholder never names one, and a query that names a
 * placeholder is a question about a record that does not exist.
 */
const PLACEHOLDER_MARK = 'RHZ';

/** A placeholder anywhere in a text: its key prefix, the mark, its number and checksum. */
const PLACEHOLDER_IN_TEXT_RE = /[A-Za-z0-9]{3}RHZ[A-Za-z0-9]{12}/g;

/** The key prefix a placeholder takes when the target's describe gives the object none. */
export const NO_KEY_PREFIX = '000';

/**
 * Where the placeholders of the records the platform writes itself with a
 * run's are numbered from, but for the contact of a person account, which has
 * its account's number: past any row a run creates, so none stands for a row
 * as well — an opportunity has one member of its owner, but a split of each
 * type held to 100 %, more than one number of its own.
 */
const PLATFORM_SEQ = 62 ** 8;

/**
 * The placeholder id of the `seq`-th record the run would create: 18
 * characters, the object's key prefix, the mark, the number in base 62 and the
 * checksum, as a real id of the object is shaped. The executor checks the ids
 * its writer hands back as it checks the target's, and puts them in the
 * lookups of the rows that name the record.
 */
export function placeholderId(keyPrefix: string | null, seq: number): string {
  const prefix =
    keyPrefix !== null && /^[A-Za-z0-9]{3}$/.test(keyPrefix) ? keyPrefix : NO_KEY_PREFIX;
  let digits = '';
  for (let rest = seq; digits.length === 0 || rest > 0; rest = Math.floor(rest / 62)) {
    digits = BASE62[rest % 62] + digits;
  }
  const id = canonicalRecordId(`${prefix}${PLACEHOLDER_MARK}${digits.padStart(9, '0')}`);
  if (id === undefined) throw new Error(`No placeholder id for record ${seq}`);
  return id;
}

/**
 * The writer a rehearsal hands the executor in place of the target's: it
 * keeps every row the run would create, in the order the run would create
 * them, and answers each with a placeholder id, as if the row had been
 * written; and every update the run would make after, answered as made.
 * Nothing reaches the target through it.
 *
 * The run's preparation is the executor's own — the read, the cleaning, the
 * picklist checks, the contact points neutralized, the decisions — run whole
 * with this writer: extracting it would have made a second copy of what a run
 * sends, and a rehearsal of that copy judges rows no run writes.
 */
export class RehearsalWriter {
  /** The rows the run would create, in order. */
  readonly rows: RehearsedRow[] = [];
  /** The updates the run would make after its inserts, in order. */
  readonly updated: RehearsedUpdate[] = [];
  /** Each placeholder, by its first 15 characters, to the row it stands for. */
  private readonly byId = new Map<string, RehearsedRow>();
  /**
   * The placeholder of the contact the platform writes with a person account
   * the run creates, by its first 15 characters, to the account's row.
   */
  private readonly personContacts = new Map<string, RehearsedRow>();
  /**
   * The placeholder of each other record the platform writes itself with those
   * the run creates, by its first 15 characters, to its object and the records
   * it is written with: the member and the splits of an opportunity's owner,
   * its primary contact role, and what {@link PlatformWrites} keeps.
   */
  private readonly platformRecords = new Map<
    string,
    { objectApiName: string; writtenWith: readonly string[] }
  >();
  /** What the platform writes with the rows, where the reads of it are answered. */
  private readonly platform?: PlatformWrites;
  /** The org the rows go to, known from the first. */
  private target?: string;
  /** Key prefix per object, asked once. */
  private readonly prefixes = new Map<string, Promise<string | null>>();
  /** The user the run writes as, asked once. */
  private writesAs?: Promise<string | undefined>;

  /**
   * @param keyPrefixOf - The target's key prefix of an object, from the
   *   describe the run holds; `null` when it gives none.
   * @param runningUser - The id of the user the run writes to the target as,
   *   the owner the platform gives an opportunity sent without one; undefined
   *   when the target does not say. Absent, none is known.
   * @param answers.platform - Whether the reads of what the platform writes
   *   with a contact, a task, an event, an email or a product are answered
   *   ({@link PlatformWrites}). Answered with none, each row the platform
   *   makes itself is kept among the run's, for a caller that sets them aside.
   * @param answers.followsFeed - Whether the target follows an object in a
   *   feed, where it adds posts of its own; absent, or when it does not say, it
   *   is taken to.
   */
  constructor(
    private readonly keyPrefixOf: (objectApiName: string) => Promise<string | null>,
    private readonly runningUser?: () => Promise<string | undefined>,
    {
      platform = true,
      followsFeed,
    }: {
      platform?: boolean;
      followsFeed?: (objectApiName: string) => Promise<boolean | undefined>;
    } = {},
  ) {
    if (!platform) return;
    this.platform = new PlatformWrites({
      idsOf: async (objectApiName) => {
        const prefix = await this.prefixOf(objectApiName);
        return (writtenWith) => this.platformId(objectApiName, prefix, writtenWith);
      },
      objectOf: (id) => this.rowOf(id)?.objectApiName,
      writesAs: () => this.writingUser(),
      followsFeed: async (objectApiName) =>
        followsFeed?.(objectApiName).catch((): undefined => undefined),
    });
  }

  /** Keep the rows, and hand each back a placeholder id: the executor's `insertRecords`. */
  readonly insertRecords = async (
    orgId: string,
    objectApiName: string,
    records: Record<string, unknown>[],
  ): Promise<InsertResult[]> => {
    const prefix = await this.prefixOf(objectApiName);
    this.target = orgId;
    return records.map((record) => {
      const seq = this.rows.length;
      const row: RehearsedRow = {
        seq,
        objectApiName,
        fields: { ...record },
        placeholderId: placeholderId(prefix, seq),
      };
      this.rows.push(row);
      this.byId.set(row.placeholderId.slice(0, 15), row);
      this.platform?.created(row);
      return { id: row.placeholderId, success: true, errors: [] };
    });
  };

  /** How many updates the run would make after its inserts. */
  get updates(): number {
    return this.updated.length;
  }

  /**
   * Keep the updates, and answer each as made: the executor's
   * `updateRecords`. The rehearsal sends one of a record the run creates in
   * the call that creates it, after its inserts; nothing here reaches the
   * target.
   */
  readonly updateRecords = async (
    _orgId: string,
    objectApiName: string,
    records: Record<string, unknown>[],
  ): Promise<UpdateResult[]> =>
    records.map((record) => {
      const recordId = typeof record['Id'] === 'string' ? record['Id'] : '';
      const fields: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(record)) {
        if (field !== 'Id' && field !== 'attributes') fields[field] = value;
      }
      const update = { seq: this.updated.length, objectApiName, recordId, fields };
      this.updated.push(update);
      this.platform?.updated(update);
      return { id: recordId, success: true, errors: [] };
    });

  /** The row a value stands for, when it is one of this writer's placeholders. */
  rowOf(value: unknown): RehearsedRow | undefined {
    if (typeof value !== 'string' || (value.length !== 15 && value.length !== 18)) return undefined;
    return this.byId.get(value.slice(0, 15));
  }

  /**
   * The person account whose contact a value stands for, when it is the
   * placeholder of the contact the platform writes with an account the run
   * creates ({@link guardQueries}).
   */
  personContactOf(value: unknown): RehearsedRow | undefined {
    if (typeof value !== 'string' || (value.length !== 15 && value.length !== 18)) return undefined;
    return this.personContacts.get(value.slice(0, 15));
  }

  /**
   * The object of the record a value stands for, when it is the placeholder of
   * one the platform writes itself with those of the run: no row of the run is
   * that record, and no call knows its id. The contact of a person account is
   * apart ({@link personContactOf}).
   */
  platformRecordOf(value: unknown): string | undefined {
    if (typeof value !== 'string' || (value.length !== 15 && value.length !== 18)) return undefined;
    return this.platformRecords.get(value.slice(0, 15))?.objectApiName;
  }

  /**
   * The object of a record the platform writes itself, the contact of a person
   * account included, and the rows of the run it writes it with: it writes
   * none with a row the target refuses, or already holds. The task of an email
   * is written with the email, and so are that task's relations.
   */
  writtenWith(value: string): WrittenWith | undefined {
    const account = this.personContactOf(value);
    if (account) return { objectApiName: CONTACT, rows: [account] };
    const record = this.platformRecords.get(value.slice(0, 15));
    return (
      record && {
        objectApiName: record.objectApiName,
        rows: record.writtenWith.flatMap((id) => {
          const row = this.rowOf(id);
          return row ? [row] : (this.writtenWith(id)?.rows ?? []);
        }),
      }
    );
  }

  /**
   * The executor's `queryRecords`, answering with no row for the records a
   * query names by a placeholder: the run reads back from the target what it
   * created — the dates of its writes — and no record stands behind one. Of a
   * query that names others too, those the target holds are asked of it; every
   * other query goes to `query` as it is.
   *
   * What the platform writes itself with the rows is answered as the target
   * would ({@link PlatformWrites}). So is the read of the contact it wrote
   * with each person account (`personContactsSoql`), for the accounts the run
   * creates. Answered with none, every person
   * account's contact went on its own, as the contact of an account the
   * target holds as a business one does: run on a large client sandbox, the
   * rehearsal sent the contact the run leaves to the platform, the target
   * refused it (`INVALID_CROSS_REFERENCE_KEY: Cannot select a person
   * account`), and the five records under it were judged under a refusal no
   * run meets.
   */
  guardQueries(query: ForgeExecutorDeps['queryRecords']): ForgeExecutorDeps['queryRecords'] {
    return async (orgId, soql, onTruncated) => {
      const accounts = accountsOfPersonContactsSoql(soql);
      if (accounts) {
        return this.personContactsOf(accounts, (held) =>
          query(orgId, personContactsSoql(held), onTruncated),
        );
      }
      const opportunities = opportunitiesOfOwnersSoql(soql);
      if (opportunities) {
        return this.ownersOf(opportunities, (held) =>
          query(orgId, opportunityOwnersSoql(held), onTruncated),
        );
      }
      const team = opportunityTeamOfSoql(soql);
      if (team) {
        return this.teamOf(
          team,
          (held) => query(orgId, opportunityTeamSoql(team.objectApiName, team.fields, held)),
          () => query(orgId, ACTIVE_SPLIT_TYPES_SOQL),
        );
      }
      const roles = contactRolesOfSoql(soql);
      if (roles) {
        return this.rolesOf(roles, (held) =>
          query(orgId, contactRolesSoql(held, roles.fields), onTruncated),
        );
      }
      const statement = this.platform && orgId === this.target ? plainStatementOf(soql) : undefined;
      const ours = statement && (await this.platform?.answer(statement));
      const asked = this.namesAPlaceholder(soql)
        ? withoutListed(soql, (value) => this.isPlaceholder(value))
        : soql;
      const theirs =
        asked === undefined || this.namesAPlaceholder(asked)
          ? []
          : await query(orgId, asked, onTruncated);
      return ours && ours.length > 0 ? [...theirs, ...ours] : theirs;
    };
  }

  /**
   * The answer to the read of the contact roles of the opportunities `roles`
   * names: the target's for those it holds, and, for each the run creates
   * with a contact, the role the platform writes with it — of that contact,
   * primary, with no role — under a placeholder of its own. The run links the
   * source's role of that contact to it, as it links it to the platform's in
   * a run, and sends the others. Answered with none, a rehearsal sent the
   * source's role beside the one the platform writes, which no run sends.
   */
  private async rolesOf(
    roles: { fields: readonly string[]; opportunities: readonly string[] },
    askTheTarget: (held: string[]) => Promise<Record<string, unknown>[]>,
  ): Promise<Record<string, unknown>[]> {
    const held = roles.opportunities.filter((id) => !this.rowOf(id));
    const answered = held.length > 0 ? await askTheTarget(held) : [];
    const ours = roles.opportunities.flatMap((id) => {
      const row = this.rowOf(id);
      const contact = row?.objectApiName === 'Opportunity' ? row.fields[CONTACT_FIELD] : undefined;
      return typeof contact === 'string' && contact !== '' ? [{ id, contact }] : [];
    });
    if (ours.length === 0) return answered;
    const prefix = await this.prefixOf(OPPORTUNITY_CONTACT_ROLE);
    // Dated as the platform dates its own, made with the opportunity: the run
    // links no role made after it.
    const at = new Date().toISOString();
    return [
      ...answered,
      ...ours.map(({ id, contact }) => {
        return asMadeWithItsOpportunity(
          {
            ...Object.fromEntries(roles.fields.map((field) => [field, null])),
            Id: this.platformId(OPPORTUNITY_CONTACT_ROLE, prefix, [id]),
            OpportunityId: id,
            [CONTACT_FIELD]: contact,
            ...(roles.fields.includes('IsPrimary') ? { IsPrimary: true } : {}),
          },
          at,
        );
      }),
    ];
  }

  /**
   * The answer to the read of the owner of each opportunity of `ids`: the
   * target's for those it holds, and, for each the run creates, the owner it
   * is sent with — an owner mapping's — or the user the run writes as, whom
   * the platform gives one sent without. One whose owner is not known is not
   * listed.
   *
   * Answered with none, the run held back every row of the team of an
   * opportunity it created — the owner's in the target "could not be read" —
   * and the owner's Overlay split, which the run writes and the platform does
   * not, never reached a rehearsal's call: a rule of the target that refuses
   * it met the run alone.
   */
  private async ownersOf(
    ids: readonly string[],
    askTheTarget: (held: string[]) => Promise<Record<string, unknown>[]>,
  ): Promise<Record<string, unknown>[]> {
    const held = ids.filter((id) => !this.rowOf(id));
    const answered = held.length > 0 ? await askTheTarget(held) : [];
    const ours: Record<string, unknown>[] = [];
    for (const id of ids) {
      const owner = await this.ownerOf(id);
      if (owner !== undefined) ours.push({ Id: id, OwnerId: owner });
    }
    return [...answered, ...ours];
  }

  /**
   * The answer to the read of the team members or the splits of the
   * opportunities `team` names: the target's for those it holds, and, for
   * each the run creates, what the platform writes with it — its owner's
   * member, role "Opportunity Owner" and access All, and its owner's split of
   * each type the target holds to a total of 100 %, under a placeholder of
   * their own. The run links its rows of the owner's to them, as it links them
   * to the platform's in a run, and sends the others.
   */
  private async teamOf(
    team: { objectApiName: string; fields: readonly string[]; opportunities: readonly string[] },
    askTheTarget: (held: string[]) => Promise<Record<string, unknown>[]>,
    splitTypes: () => Promise<Record<string, unknown>[]>,
  ): Promise<Record<string, unknown>[]> {
    const { objectApiName, fields, opportunities } = team;
    const held = opportunities.filter((id) => !this.rowOf(id));
    const answered = held.length > 0 ? await askTheTarget(held) : [];
    const ours = opportunities.filter((id) => this.rowOf(id)?.objectApiName === 'Opportunity');
    if (ours.length === 0) return answered;
    const userField = TEAM_USER_FIELD[objectApiName];
    const split = objectApiName === OPPORTUNITY_SPLIT;
    const types = split
      ? (await splitTypes()).flatMap((type) =>
          typeof type['Id'] === 'string' &&
          (type['IsTotalValidated'] === true || type['IsTotalValidated'] === 'true')
            ? [type['Id']]
            : [],
        )
      : [undefined];
    const written = split ? OPPORTUNITY_SPLIT : OPPORTUNITY_TEAM_MEMBER;
    const prefix = await this.prefixOf(written);
    const values = WRITTEN_BY_THE_PLATFORM[objectApiName] ?? {};
    const records: Record<string, unknown>[] = [];
    for (const id of ours) {
      const owner = await this.ownerOf(id);
      if (owner === undefined) continue;
      for (const type of types) {
        records.push({
          Id: this.platformId(written, prefix, [id]),
          OpportunityId: id,
          [userField]: owner,
          ...(type !== undefined ? { SplitTypeId: type } : {}),
          ...Object.fromEntries(fields.map((field) => [field, values[field] ?? null])),
        });
      }
    }
    return [...answered, ...records];
  }

  /**
   * The owner of the opportunity a placeholder stands for: the one it is
   * sent with, or the user the run writes as. Undefined for any other value,
   * or when neither is known.
   */
  private async ownerOf(id: string): Promise<string | undefined> {
    const row = this.rowOf(id);
    if (row?.objectApiName !== 'Opportunity') return undefined;
    const sent = row.fields['OwnerId'];
    if (typeof sent === 'string' && sent !== '') return sent;
    return this.writingUser();
  }

  /** The user the run writes as; undefined when nothing says. */
  private writingUser(): Promise<string | undefined> {
    this.writesAs ??= this.runningUser
      ? this.runningUser().catch(() => undefined)
      : Promise.resolve(undefined);
    return this.writesAs;
  }

  /** The placeholder of one more record the platform writes itself, with the records named. */
  private platformId(
    objectApiName: string,
    prefix: string | null,
    writtenWith: readonly string[],
  ): string {
    const id = placeholderId(prefix, PLATFORM_SEQ + this.platformRecords.size);
    this.platformRecords.set(id.slice(0, 15), { objectApiName, writtenWith });
    return id;
  }

  /**
   * The answer to the read of the contact of each of `ids`: the target's for
   * the accounts it holds, and, for each the run creates, the placeholder of
   * the contact the platform writes with it — or none, the row going as a
   * business account. The run sends a person account without its name, which
   * the platform computes, and one the target takes as a business account
   * with it (`RecordCleaner`): the platform writes a contact with the first
   * alone.
   */
  private async personContactsOf(
    ids: readonly string[],
    askTheTarget: (held: string[]) => Promise<Record<string, unknown>[]>,
  ): Promise<Record<string, unknown>[]> {
    const held = ids.filter((id) => !this.rowOf(id));
    const answered = held.length > 0 ? await askTheTarget(held) : [];
    const ours = ids.flatMap((id) => (this.rowOf(id)?.objectApiName === ACCOUNT ? [id] : []));
    if (ours.length === 0) return answered;
    const prefix = await this.prefixOf(CONTACT);
    return [
      ...answered,
      ...ours.map((id) => {
        const account = this.rowOf(id) as RehearsedRow;
        if ('Name' in account.fields) return { Id: id, [PERSON_CONTACT_FIELD]: null };
        const contact = placeholderId(prefix, account.seq);
        this.personContacts.set(contact.slice(0, 15), account);
        return { Id: id, [PERSON_CONTACT_FIELD]: contact };
      }),
    ];
  }

  private namesAPlaceholder(text: string): boolean {
    for (const [candidate] of text.matchAll(PLACEHOLDER_IN_TEXT_RE)) {
      if (this.isPlaceholder(candidate)) return true;
    }
    return false;
  }

  /** Whether a value stands for a record that is in no org. */
  private isPlaceholder(value: string): boolean {
    return (
      this.rowOf(value) !== undefined ||
      this.personContactOf(value) !== undefined ||
      this.platformRecordOf(value) !== undefined
    );
  }

  private prefixOf(objectApiName: string): Promise<string | null> {
    let prefix = this.prefixes.get(objectApiName);
    if (!prefix) {
      prefix = this.keyPrefixOf(objectApiName).catch(() => null);
      this.prefixes.set(objectApiName, prefix);
    }
    return prefix;
  }
}

/**
 * The executor's deps for a rehearsal: the run's reads, every query that
 * names a placeholder answered with none, and the rehearsal's writer in place
 * of each that writes. No upsert — a rehearsal judges what a row would become
 * created — and no file: what copies files is left out, so a run asked to
 * copy them would be refused, and the caller asks for none.
 */
export function rehearsalExecutorDeps(
  reads: ForgeExecutorDeps,
  writer: RehearsalWriter,
): ForgeExecutorDeps {
  return {
    queryRecords: writer.guardQueries(reads.queryRecords),
    describeFields: reads.describeFields,
    isObjectCreatable: reads.isObjectCreatable,
    describeObject: reads.describeObject,
    recordTypePicklists: reads.recordTypePicklists,
    batchStrategy: reads.batchStrategy,
    anonymize: reads.anonymize,
    requestsSent: reads.requestsSent,
    insertRecords: writer.insertRecords,
    updateRecords: writer.updateRecords,
  };
}
