/**
 * The people the records of a masking point at, as its Redact rules read
 * their texts for them: the contact of a case, the contact or the lead of a
 * task, the person of an account, the user who owns a record, where the run
 * masks their names too.
 *
 * A Redact rule knew what its own record holds alone: "Rémi a appelé" and
 * "Rappeler Rémi Roy" in the subject of a case kept the name of its contact,
 * whose own record the same run gave a made-up one. The lookups of the
 * records with a text are read by their ids, then the people they point at,
 * with the fields and the filter the run masks them by: what it writes over
 * their names is what their texts are given (`RunNames`). A person's full name
 * is replaced in any text, as is their last name after a civility; their first
 * or their last name alone, in those about them. In a masking that replaces the
 * recognized personal fields, those of an object an admin added are among them,
 * each by the fields that name them (`fieldsOfAPerson`), and the texts of a
 * record on another, a comment on a case, are about whom that one points at.
 *
 * The companies those records are tied to are looked for with them, each by
 * the name the run writes on its account (`CompaniesOfTheRows`).
 *
 * What it takes is a name as the org holds it now: the objects with a text go
 * before the people and the accounts ({@link textsFirst}), whose names a run
 * resumed would else find made up already. Someone the run leaves as they are, by its filter or
 * its template, keeps their name in the texts too; but in a masking that
 * replaces the recognized personal fields, whose texts name nobody whatever
 * their own record keeps (`PeopleNotMasked`).
 *
 * The names are held in memory for the time of the run, no more than
 * {@link PEOPLE_MOST} at once, and never written, said nor logged. A read that
 * failed for a reason that may pass, a connection dropped, is asked again, and
 * then fails the run as the read of a page does, whose resume masks the rows.
 * One the org refuses stops nothing, nor do accounts masked before this run
 * whose names it no longer knows: the run ends partial, naming the object
 * ({@link PeopleOfTheRows.notRead}), and the verification of the masking finds
 * what the texts kept.
 */

import type { DataOpsAnonymizationRule } from '@sandforge/shared';

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { lettingOthersAnswer, type RecordByRecord } from '../../core/common/recordByRecord.js';
import { askedAgain, mayPassByTheNextRun } from '../../core/common/passingFailure.js';
import type { PagedReads } from '../../core/common/soqlQueryHelper.js';
import { assertSoqlIdentifier, assertSoqlWhere } from '../../core/common/soqlValidator.js';
import type { AccountsBefore, ValuesHeld } from './accountsBefore.js';
import type { AnonymizationEngine } from './AnonymizationEngine.js';
import { rowsById } from './archivedActivities.js';
import type { RuleOnItsField } from './fieldTakes.js';
import { isFilledValue } from './personalDataFields.js';
import { CompaniesOfTheRows, masksACompany } from './companiesOfTheRows.js';
import { keyBatches, soqlLiteral } from '../sync/SyncSimulation.js';
import { feedOf } from './maskingFeed.js';
import { idKey, mayBeAnId, RunNames } from './runNames.js';
import { namesSomeoneElse } from './everyPersonalField.js';
import { isOtherFirstNameField } from './firstNameFields.js';
import {
  parentsRead,
  PeopleNotMasked,
  readsOfPeopleNotMasked,
  readsOfPeopleThrough,
} from './peopleNotMasked.js';
import {
  lookupsAtPeople,
  nobodysOf,
  peopleNamedBy,
  peopleReachedFrom,
  type PointingField,
} from './peoplePointedAt.js';
import { RECORD_NOT_VISIBLE } from './parentsOfTexts.js';
import { mayBePeople, type PersonObjectField } from './personObjects.js';
import { fieldsOfAPerson, type FieldsOfAPerson } from './personRecords.js';
import { lookupsThrough, objectsBetween, type AccountsOfRecords } from './recordsWithAnAccount.js';
import type { NamesAround } from './textRedaction.js';

type Row = Record<string, unknown>;

/** The most people held at once: past it, those of the next records are read anew. */
const PEOPLE_MOST = 100_000;

/** The ids one statement reads. */
const IDS_PER_READ = 200;

/** What the run masks of an object, and what it reads it with. */
export interface MaskedObject {
  rules: readonly RuleOnItsField[];
  select: string;
  rulesOf: (row: Row) => DataOpsAnonymizationRule[];
  lengths: ReadonlyMap<string, number>;
}

/** What it asks of the run and of the org. */
export interface PeopleReads {
  /** The objects of the run, each with the filter its rows are held to, and what the run masks of it. */
  objects: ReadonlyArray<{
    objectApiName: string;
    where?: string | undefined;
    masked: () => Promise<MaskedObject>;
  }>;
  describe: (objectApiName: string) => Promise<{
    fields: ReadonlyArray<{
      name: string;
      referenceTo?: readonly string[] | null | undefined;
      length?: number | null | undefined;
      filterable?: boolean | undefined;
    }>;
    keyPrefix?: string | null | undefined;
  }>;
  conn: PagedReads;
  engine: Pick<AnonymizationEngine, 'anonymizeAhead'>;
  /**
   * The rules drawn from the org, of a run that replaces the recognized
   * personal fields: the texts then keep the name of nobody their records
   * point at, whether the run masks them or not. Absent under any other
   * template.
   */
  automatic?: object;
  /** The accounts masked before this run, which carries another on. */
  accountsBefore?: AccountsBefore | undefined;
  /** The names of the accounts someone renamed before they were masked. */
  accountsRenamed?: (() => Promise<ValuesHeld>) | undefined;
  /** What the log names the run by. */
  about: string;
  log: (line: string) => void;
  /** Told each request it sent. */
  asked?: (context: string) => void;
  /** Whether the run is to make no call more; never, when absent. */
  halted?: () => boolean;
}

/** An object whose records are people the run masks the names of. */
interface People extends MaskedObject {
  objectApiName: string;
  where?: string | undefined;
  prefix?: string | null | undefined;
  /** The other first names of theirs it masks, the one they prefer. */
  others: readonly string[];
  /** The fields it masks that name someone else whole on their record, their assistant. */
  beside: readonly string[];
  /** Whether they are found by their name, which a lookup's field does not say: the org filters on it. */
  byName: boolean;
  /** Whether it leaves their first name as it is, which the rows it masks are read without. */
  keepsFirstName: boolean;
  /** The fields that name them on an object an admin added, of those the run masks. */
  own?: FieldsOfAPerson;
}

/**
 * The rules a person's record is masked by, but those of its texts, which say
 * nothing of its name: a contact of fourteen texts had each redacted once more
 * for its name alone, 18 seconds for 1,500 of them before the first was masked.
 */
const overTheName = (people: People, row: Row): RuleOnItsField[] =>
  people
    .rulesOf(row)
    .filter(({ fieldApiName, method }) => method !== 'redact' || fieldApiName === 'FirstName');

/** Whether rules mask the last name of a record, by which its person is named with their first name or without. */
function masksAPerson(fields: ReadonlyArray<{ field: string; redacts: boolean }>): boolean {
  return fields.some(({ field, redacts }) => !redacts && field.toLowerCase() === 'lastname');
}

/**
 * The fields rules mask a person's name in on an object an admin added, those
 * of their two names or the `Name` of their record: a masking that anonymizes
 * everything alone writes one there. Undefined for none.
 *
 * @param described - Every field of the object, where a describe is at hand: a
 *   birthdate no rule masks, empty on each record, says who they are too.
 */
function masksTheirOwnName(
  objectApiName: string,
  fields: ReadonlyArray<{ field: string; redacts: boolean; type?: string }>,
  described: readonly PersonObjectField[] = fields.map(({ field, type }) => ({
    name: field,
    ...(type ? { type } : {}),
  })),
): FieldsOfAPerson | undefined {
  const own = fieldsOfAPerson(objectApiName, described);
  if (!own) return undefined;
  const masked = new Set(fields.flatMap(({ field, redacts }) => (redacts ? [] : [field])));
  const { first, last } = own;
  const isPair = first !== undefined && last !== undefined && masked.has(first) && masked.has(last);
  const whole = own.whole.filter((name) => masked.has(name));
  if (!isPair && whole.length === 0) return undefined;
  return {
    ...(isPair ? { first, last } : {}),
    others: own.others.filter((name) => masked.has(name)),
    whole,
  };
}

/** The columns people are read by, their first name among them where no rule masks it. */
const withTheirFirstName = (select: string, fields: ReadonlyArray<{ name: string }>): string =>
  !/\bFirstName\b/i.test(select) && fields.some(({ name }) => name === 'FirstName')
    ? `${select}, FirstName`
    : select;

/**
 * The objects of a masking, in the order it masks them: those that are people
 * last, and the accounts that are none before them, where another has a text
 * to redact, whose records' people and companies are read by the names the org
 * still holds. A text of a person names their company, one of an account its
 * people: the people go last, since the run holds the companies it masked.
 *
 * @param rulesOf - The template's rules for an object, its person accounts' among them.
 */
export function textsFirst<T>(
  objects: readonly T[],
  rulesOf: (object: T) => ReadonlyArray<{ fieldPattern: string; ruleType: string }>,
): T[] {
  const read = objects.map((object) => {
    const rules = rulesOf(object).map(({ fieldPattern, ruleType }) => ({
      field: fieldPattern.slice(fieldPattern.indexOf('.') + 1),
      redacts: ruleType === 'redact',
    }));
    const [name = ''] = rulesOf(object).map(({ fieldPattern }) => fieldPattern.split('.')[0]);
    const isPeople = masksAPerson(rules) || masksTheirOwnName(name, rules) !== undefined;
    const last = isPeople ? 2 : masksACompany(name, rules) ? 1 : 0;
    return { object, last, redacts: rules.some((rule) => rule.redacts) };
  });
  if (!read.some(({ last, redacts }) => redacts && last < 2)) return [...objects];
  return [0, 1, 2].flatMap((turn) =>
    read.filter(({ last }) => last === turn).map(({ object }) => object),
  );
}

/** Thrown out of a read the run was stopped in, some of what it asked for not read. */
class StoppedShort extends Error {}

/** Whether two API names name one object: Salesforce reads them whatever their case. */
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A name held whole as the org composes the `Name` of a person, "Lindqvist, Astrid" put back in its order; undefined for one word. */
function nameAsTheOrgComposes(held: unknown): string | undefined {
  if (typeof held !== 'string') return undefined;
  const [last, first, ...others] = held.split(',').map((part) => part.trim().replace(/\s+/g, ' '));
  if (others.length > 0) return undefined;
  const name = first ? `${first} ${last}` : last;
  return name.includes(' ') ? name : undefined;
}

/** `ids` as a statement lists them, each checked to be one. */
const listed = (ids: readonly string[]): string =>
  ids
    .filter((id) => /^[A-Za-z0-9]+$/.test(id))
    .map((id) => `'${id}'`)
    .join(', ');

/** The people of a masking's records: see the module's comment. */
export class PeopleOfTheRows {
  private names: RunNames;

  /** The people read, or that the org did not give, by the first fifteen characters of their ids. */
  private readonly known = new Set<string>();

  /** The names people were asked for by, in lower case ({@link readByName}), and the objects the org gives none so. */
  private readonly askedByName = new Set<string>();
  private readonly refusedByName = new Set<string>();

  private people: Promise<People[]> | undefined;

  /** The objects the org refused a read of. */
  private readonly refusedObjects = new Set<string>();

  /** Those people of which the run does not mask were not all given, the ones it refused among them. */
  private readonly notGiven = new Set<string>();

  /** Reads the people the run does not mask; undefined where their names stay in the texts too. */
  private notMasked: PeopleNotMasked | undefined;

  /** Reads the records the rows are on, for whom they point at. */
  private parents: AccountsOfRecords;

  /** The objects the org refused a read of, for the companies the texts are about. */
  private readonly refusedForCompanies = new Set<string>();

  /** Why the names some accounts had before they were masked are not known; undefined where they are. */
  private namesLost: string | undefined;

  private readonly companies: CompaniesOfTheRows;

  constructor(private readonly reads: PeopleReads) {
    this.names = this.nobodyYet();
    this.notMasked = this.others();
    this.parents = this.theirParents();
    const accounts = reads.objects.find(({ objectApiName }) => sameName(objectApiName, 'Account'));
    this.companies = new CompaniesOfTheRows({
      engine: reads.engine,
      everyone: reads.automatic !== undefined,
      describe: (name) => this.asked(name, () => reads.describe(name), this.refusedForCompanies),
      rows: (name, ids, statement) =>
        this.inParts(name, ids, (part) => statement(listed(part)), this.refusedForCompanies),
      masked: async () => {
        const masked = accounts && (await this.asked('Account', accounts.masked));
        const rules = (masked?.rules ?? []).map(({ fieldApiName, method }) => ({
          field: fieldApiName,
          redacts: method === 'redact',
        }));
        return masked && masksACompany('Account', rules)
          ? { ...masked, where: accounts.where }
          : undefined;
      },
      notGiven: (name, err) => {
        if (!this.refusedForCompanies.has(name)) this.leftOut(name, err);
      },
      before: reads.accountsBefore,
      renamed: reads.accountsRenamed,
      lost: (why) => {
        if (this.namesLost !== undefined) return;
        this.namesLost = why;
        reads.log(
          `[WARN] ${reads.about}: the names accounts had before they were masked are not all ` +
            `known, which the texts tied to them may still say: ${why}`,
        );
      },
    });
  }

  /** Note an object some of whose people or companies the org did not give, told once. */
  private leftOut(objectApiName: string, err: unknown): void {
    if (this.notGiven.has(objectApiName)) return;
    this.notGiven.add(objectApiName);
    const { about, log } = this.reads;
    log(
      `[WARN] ${about}: ${objectApiName} was not read whole for whom the texts are about, whose ` +
        `name may stay in them: ${extractErrorMessage(err)}`,
    );
  }

  /** How the records the rows are on are read: a comment is about the contact of its case. */
  private theirParents(): AccountsOfRecords {
    return parentsRead({
      describe: (name) => this.asked(name, () => this.reads.describe(name)),
      rows: (name, ids, statement) => this.inParts(name, ids, (part) => statement(listed(part))),
    });
  }

  /** Names to take people into, each letter read as it is typed where the run anonymizes everything. */
  private nobodyYet(): RunNames {
    return new RunNames(undefined, this.reads.automatic !== undefined);
  }

  /** How the people the run does not mask are read, into the names it holds now. */
  private others(): PeopleNotMasked | undefined {
    const { automatic, describe, conn, engine, about, asked, halted } = this.reads;
    if (!automatic) return undefined;
    return new PeopleNotMasked({
      names: this.names,
      describe,
      conn,
      engine,
      asked: (name) => asked?.(`${about} query ${name}`),
      halted: () => halted?.() === true,
      refused: (name, err) => this.leftOut(name, err),
    });
  }

  /** The objects the org refused to give the lookups or the people of. */
  private get refused(): string[] {
    return [...new Set([...this.refusedObjects, ...this.notGiven, ...this.refusedForCompanies])];
  }

  /** Those, and the accounts where some were masked before by a name no longer known: names of theirs may stay in texts. */
  get notRead(): string[] {
    return [...new Set([...this.refused, ...(this.namesLost === undefined ? [] : ['Account'])])];
  }

  /**
   * What the run says of those objects, and what takes the names out; nothing
   * when it knew them all.
   *
   * @param keptIn - The backup that holds the values it wrote over, their names among them.
   */
  notReadSentence(keptIn: string | undefined): string {
    const readThem =
      'ead those texts, or mask their fields with a method that replaces them whole, Nullify ' +
      'or Constant.';
    const lost =
      this.namesLost === undefined
        ? ''
        : ' The texts of records tied to accounts masked before may still say the names those ' +
          `accounts had, which this run does not know: ${this.namesLost}. R${readThem}`;
    const named = this.refused.join(', ');
    if (named === '') return lost;
    return (
      ` The org refused to give, in ${named}, whom the texts of this masking are about: their ` +
      'names may stay in those texts. ' +
      (keptIn === undefined
        ? `No snapshot kept those names to look for: r${readThem}`
        : `Verify the masking to find them. To take them out, restore ${keptIn}, let the user ` +
          `this run connects as read ${named}, and mask again.`) +
      lost
    );
  }

  /**
   * What the texts of rows about to be masked are read for, row by row:
   * undefined for a row none of whose texts is redacted, or where the run
   * masks the name of no person and no company.
   *
   * @param rulesOf - The rules a row is masked by.
   * @returns Undefined when the run was stopped as it read them: the rows are
   *   not to be masked, nor counted, which their resume does.
   */
  async of(
    objectApiName: string,
    rows: readonly Row[],
    rulesOf: (row: Row) => readonly DataOpsAnonymizationRule[],
  ): Promise<((row: Row) => NamesAround | undefined) | undefined> {
    const texts = rows.filter((row) =>
      rulesOf(row).some(
        ({ method, fieldApiName }) =>
          (method === 'redact' ||
            // Whoever wrote in, and an assistant, take the name of their record.
            (this.reads.automatic && method === 'fake' && namesSomeoneElse(fieldApiName))) &&
          isFilledValue(row[fieldApiName]),
      ),
    );
    // Of the accounts, those without a text among them: the texts of their contacts say them.
    await this.companies.take(objectApiName, rows);
    const people = texts.length > 0 ? await this.peopleObjects() : [];
    const ofNobody = people.length === 0 && !this.notMasked;
    if (texts.length === 0 || (ofNobody && !(await this.companies.areSought()))) {
      return () => undefined;
    }
    if (this.known.size > PEOPLE_MOST || this.names.room === 0) {
      this.names = this.nobodyYet();
      this.known.clear();
      this.askedByName.clear();
      this.notMasked = this.others();
      this.parents = this.theirParents();
    }
    // Of an object that is people itself, those of the rows, as they are read.
    const own = people.find((each) => sameName(each.objectApiName, objectApiName));
    let lookups: Map<string, Row>;
    let companiesOf: Awaited<ReturnType<CompaniesOfTheRows['of']>>;
    /** A row, with whom and what it points at. */
    const withLookups = (row: Row): Row => ({ ...lookups.get(idKey(String(row['Id']))), ...row });
    try {
      if (own) await this.take(own, await this.withFirstNames(own, rows));
      await this.readByName(people, texts, rulesOf);
      const atPeople = (await this.lookupsAt(objectApiName, people)).map(({ field }) => field);
      const atCompanies = await this.companies.lookupsOf(objectApiName);
      const atParents = await this.lookupsAtParents(objectApiName);
      lookups = await this.lookupsOf(objectApiName, texts, [
        ...new Set([...atPeople, ...atCompanies, ...atParents]),
      ]);
      await this.read(
        people,
        [...lookups.values()].flatMap((row) => atPeople.map((field) => row[field])),
      );
      await this.readNotMasked(objectApiName, texts, lookups);
      if (atParents.length > 0) {
        await this.readParents(objectApiName, people, texts.map(withLookups));
      }
      companiesOf = await this.companies.of(objectApiName, texts.map(withLookups));
    } catch (err: unknown) {
      if (err instanceof StoppedShort) return undefined;
      throw err;
    }
    if (this.reads.halted?.() === true) return undefined;
    const { names } = this;
    return (row) => {
      const read = withLookups(row);
      const companies = companiesOf(read);
      if (!names.empty) return { ...names.around(read), companies };
      return companies.length > 0
        ? { companies, foundIn: () => [], withoutItsOwn: true }
        : undefined;
    };
  }

  /** Read who the rows point at and the run does not mask, where their names go too. */
  private async readNotMasked(
    objectApiName: string,
    rows: readonly Row[],
    lookups: ReadonlyMap<string, Row>,
  ): Promise<void> {
    if (!this.notMasked || this.reads.halted?.() === true) return;
    const described = await this.asked(objectApiName, () => this.reads.describe(objectApiName));
    if (!described) return;
    await this.notMasked.readFor(
      objectApiName,
      described.fields,
      rows.map(({ Id }) => ({ ...lookups.get(idKey(String(Id))), Id })),
    );
  }

  /** The lookups of an object at the records its own are on, where whom those point at is looked for. */
  private async lookupsAtParents(objectApiName: string): Promise<string[]> {
    if (!this.notMasked) return [];
    const described = await this.asked(objectApiName, () => this.reads.describe(objectApiName));
    const fields = described?.fields ?? [];
    if (objectsBetween(fields).length === 0) return [];
    return lookupsThrough(fields).map(({ field }) => assertSoqlIdentifier(field));
  }

  /** About how many requests {@link readParents} sends for two hundred rows. */
  private async readsThrough(fields: Parameters<typeof objectsBetween>[0]): Promise<number> {
    const between = new Map<string, readonly PointingField[]>();
    for (const name of new Set(objectsBetween(fields).flat())) {
      const described = await this.asked(name, () => this.reads.describe(name));
      const theirs = described?.fields ?? [];
      const nobodys = new Set(await this.nobodysAmong(name, theirs));
      // A lookup at records that are nobody leads to no read.
      between.set(
        name,
        theirs.filter((field) => {
          const named = peopleNamedBy(field);
          return named.length === 0 || named.some((to) => !nobodys.has(to));
        }),
      );
    }
    return readsOfPeopleThrough(fields, (name) => between.get(name));
  }

  /** Of the objects an admin added that the records of an object point at, those whose records are nobody. */
  private nobodysAmong(objectApiName: string, fields: readonly PointingField[]): Promise<string[]> {
    return nobodysOf(peopleReachedFrom(objectApiName, fields, { users: true }), async (name) => {
      const described = await this.asked(name, () => this.reads.describe(name));
      if (!described) throw new Error(`${name} was not described.`);
      return described.fields;
    });
  }

  /** Read whom the records the rows are on point at, those the run masks as it masks them, and tie them to those. */
  private async readParents(
    objectApiName: string,
    people: readonly People[],
    rows: readonly Row[],
  ): Promise<void> {
    if (this.reads.halted?.() === true) return;
    const described = await this.asked(objectApiName, () => this.reads.describe(objectApiName));
    const { read, by, unseen } = await this.parents.readFor(described?.fields ?? [], rows);
    for (const { objectApiName: name, lookupShown } of unseen) {
      if (lookupShown && !this.refusedObjects.has(name)) this.leftOut(name, RECORD_NOT_VISIBLE);
    }
    const ids = read.flatMap(({ Id: _, ...lookups }) => Object.values(lookups));
    if (ids.length === 0) return;
    await this.read(people, ids);
    await this.notMasked?.readNamed(by, read);
    for (const row of read) this.names.tie(row);
  }

  /**
   * About how many requests the texts of the rows of one statement send beside
   * their update: the reads of {@link of}, their lookups, then the people each
   * may point at, those a relation ties to them past its first page left out,
   * whom the records they are on do, and the companies, with the records they
   * are read through;
   * of people whose first name the run leaves, that name; those named whole in
   * a field, by that name; and, of an object the
   * org follows in the feed of its records, the call the texts go in apart
   * (`UpdatesWithoutPost.update`).
   *
   * @returns None for an object with no text to redact.
   */
  async readsPerBatch(objectApiName: string): Promise<number> {
    const entry = this.reads.objects.find((each) => sameName(each.objectApiName, objectApiName));
    const masked = entry && (await this.asked(objectApiName, entry.masked));
    if (!masked?.rules.some(({ method }) => method === 'redact')) return 0;
    const described = await this.asked(objectApiName, () => this.reads.describe(objectApiName));
    const apart = feedOf(described) === undefined ? 0 : 1;
    const people = await this.peopleObjects();
    const own = people.find((each) => sameName(each.objectApiName, objectApiName));
    const isByName =
      this.reads.automatic !== undefined &&
      masked.rules.some(
        ({ method, fieldApiName }) => method === 'fake' && namesSomeoneElse(fieldApiName),
      );
    const ofTheirOwn =
      (own?.keepsFirstName ? 1 : 0) + (isByName ? people.filter((each) => each.byName).length : 0);
    const at = await this.lookupsAt(objectApiName, people);
    const whole = new Set(people.filter(({ where }) => !where?.trim()).map((o) => o.objectApiName));
    if (this.notMasked && described) {
      for (const name of await this.nobodysAmong(objectApiName, described.fields)) whole.add(name);
    }
    const notMasked =
      this.notMasked && described
        ? readsOfPeopleNotMasked(objectApiName, described.fields, whole) +
          (await this.readsThrough(described.fields))
        : 0;
    const ofCompanies = await this.companies.readsPerBatch(objectApiName);
    if (at.length === 0) {
      return ofTheirOwn + notMasked + apart + ofCompanies + (ofCompanies > 0 ? 1 : 0);
    }
    // Every id goes to an object whose ids start as the org did not say.
    const reads = people.map(({ objectApiName: name, prefix }) =>
      prefix ? at.filter(({ to }) => to.some((each) => sameName(each, name))).length : at.length,
    );
    return reads.reduce(
      (sum, each) => sum + each,
      1 + ofTheirOwn + notMasked + apart + ofCompanies,
    );
  }

  /** The objects of the run whose records are people. */
  private async peopleObjects(): Promise<People[]> {
    this.people ??= (async () => {
      const people: People[] = [];
      for (const { objectApiName, where, masked: read } of this.reads.objects) {
        const masked = await this.asked(objectApiName, read);
        const fields = (masked?.rules ?? []).map(({ fieldApiName, method, takes }) => ({
          field: fieldApiName,
          redacts: method === 'redact',
          ...(takes?.type ? { type: takes.type } : {}),
        }));
        const mayBeTheirs = this.reads.automatic !== undefined && mayBePeople(objectApiName);
        if (!masked || !(mayBeTheirs || masksAPerson(fields))) continue;
        const described = await this.asked(objectApiName, () => this.reads.describe(objectApiName));
        if (!described) continue;
        const own = mayBeTheirs
          ? (masksTheirOwnName(objectApiName, fields) ??
            masksTheirOwnName(objectApiName, fields, described.fields))
          : undefined;
        if (mayBeTheirs && !own) continue;
        const select = withTheirFirstName(masked.select, described.fields);
        people.push({
          ...masked,
          select,
          beside: this.reads.automatic
            ? fields.flatMap(({ field, redacts }) =>
                !redacts && namesSomeoneElse(field) ? [field] : [],
              )
            : [],
          byName: described.fields.some(
            ({ name, filterable }) => name === 'Name' && filterable !== false,
          ),
          keepsFirstName: select !== masked.select,
          ...(own ? { own } : {}),
          objectApiName,
          where,
          prefix: described.keyPrefix,
          others: fields.flatMap(({ field, redacts }) =>
            !redacts && isOtherFirstNameField(field) ? [field] : [],
          ),
        });
      }
      return people;
    })().catch((err: unknown) => {
      // Failed for a reason that may pass: read again by the next rows.
      this.people = undefined;
      throw err;
    });
    return this.people;
  }

  /** The fields of an object that point at people, each with the objects it may point at. */
  private async lookupsAt(
    objectApiName: string,
    people: readonly People[],
  ): Promise<Array<{ field: string; to: readonly string[] }>> {
    if (people.length === 0 && !this.notMasked) return [];
    const described = await this.asked(objectApiName, () => this.reads.describe(objectApiName));
    const fields = described?.fields ?? [];
    const atAnyone = new Set(this.notMasked ? lookupsAtPeople(fields, true) : []);
    return fields.flatMap((field) => {
      const { name, referenceTo } = field;
      const isAt = referenceTo?.some((to) =>
        people.some((each) => sameName(each.objectApiName, to)),
      );
      return referenceTo && (isAt || atAnyone.has(field))
        ? [{ field: assertSoqlIdentifier(name), to: referenceTo }]
        : [];
    });
  }

  /** The lookups of rows, by the first fifteen characters of each row's id. */
  private async lookupsOf(
    objectApiName: string,
    rows: readonly Row[],
    lookups: readonly string[],
  ): Promise<Map<string, Row>> {
    const held = new Map<string, Row>();
    if (lookups.length === 0) return held;
    const ids = rows.map(({ Id }) => Id).filter(mayBeAnId);
    const from = assertSoqlIdentifier(objectApiName);
    const select = ['Id', ...lookups].join(', ');
    const read = await this.inParts(
      objectApiName,
      ids,
      (part) => `SELECT ${select} FROM ${from} WHERE Id IN (${listed(part)})`,
    );
    for (const row of read) {
      held.set(
        idKey(String(row['Id'])),
        Object.fromEntries(lookups.map((field) => [field, row[field]])),
      );
    }
    return held;
  }

  /** Read the people of `ids` it does not know, of the records the run masks alone. */
  private async read(people: readonly People[], ids: readonly unknown[]): Promise<void> {
    const wanted = new Map<string, string>();
    for (const id of ids) {
      if (mayBeAnId(id) && !this.known.has(idKey(id))) wanted.set(idKey(id), id);
    }
    if (wanted.size === 0) return;
    for (const each of people) {
      const { objectApiName, prefix, where, select } = each;
      const its = [...wanted.values()].filter((id) => !prefix || id.startsWith(prefix));
      if (its.length === 0) continue;
      const filter = where?.trim() ? `(${assertSoqlWhere(where.trim())}) AND ` : '';
      const from = assertSoqlIdentifier(objectApiName);
      await this.take(
        each,
        await this.inParts(
          objectApiName,
          its,
          (part) => `SELECT ${select} FROM ${from} WHERE ${filter}Id IN (${listed(part)})`,
        ),
      );
    }
    for (const key of wanted.keys()) this.known.add(key);
  }

  /**
   * Read whom the rows name whole in a field of theirs, a case's web name, a
   * contact's assistant, of the people the run masks: no lookup points at
   * them, and they take the name of their record.
   */
  private async readByName(
    people: readonly People[],
    rows: readonly Row[],
    rulesOf: (row: Row) => readonly DataOpsAnonymizationRule[],
  ): Promise<void> {
    if (!this.reads.automatic) return;
    const wanted = new Set<string>();
    for (const row of rows) {
      for (const { method, fieldApiName } of rulesOf(row)) {
        if (method !== 'fake' || !namesSomeoneElse(fieldApiName)) continue;
        const name = nameAsTheOrgComposes(row[fieldApiName]);
        if (name === undefined || this.askedByName.has(name.toLowerCase())) continue;
        this.askedByName.add(name.toLowerCase());
        wanted.add(name);
      }
    }
    if (wanted.size === 0) return;
    const { about, asked, conn, halted } = this.reads;
    for (const each of people) {
      const { objectApiName, where, select, byName } = each;
      if (!byName) continue;
      const filter = where?.trim() ? `(${assertSoqlWhere(where.trim())}) AND ` : '';
      const from = assertSoqlIdentifier(objectApiName);
      for (const part of keyBatches([...wanted])) {
        if (halted?.() === true) throw new StoppedShort();
        const names = part.map(soqlLiteral).join(', ');
        const soql = `SELECT ${select} FROM ${from} WHERE ${filter}Name IN (${names})`;
        const read = await this.asked(
          objectApiName,
          () =>
            rowsById(conn, objectApiName, soql).finally(() =>
              asked?.(`${about} query ${objectApiName}`),
            ),
          this.refusedByName,
        );
        if (!read) break;
        await this.take(each, read);
      }
    }
  }

  /**
   * Rows that are people, with the first name each holds where the run leaves
   * it as it is and reads none: known by their last name alone, "Marie
   * Dupont" on Marie's own record lost a first name the run keeps.
   */
  private async withFirstNames(people: People, rows: readonly Row[]): Promise<readonly Row[]> {
    if (!people.keepsFirstName) return rows;
    const ids = rows.map(({ Id }) => Id).filter(mayBeAnId);
    const wanted = ids.filter((id) => !this.known.has(idKey(id)));
    if (wanted.length === 0) return rows;
    const from = assertSoqlIdentifier(people.objectApiName);
    const read = await this.inParts(
      people.objectApiName,
      wanted,
      (part) => `SELECT Id, FirstName FROM ${from} WHERE Id IN (${listed(part)})`,
    );
    const firsts = new Map(read.map((row) => [idKey(String(row['Id'])), row['FirstName']]));
    return rows.map((row) => ({ ...row, FirstName: firsts.get(idKey(String(row['Id']))) }));
  }

  /** Take the names of people as the org holds them, with what the run writes over them. */
  private async take(people: People, rows: readonly Row[]): Promise<void> {
    await lettingOthersAnswer(this.taking(people, rows), () => {
      if (this.reads.halted?.() === true) throw new StoppedShort();
    });
  }

  private *taking(people: People, rows: readonly Row[]): RecordByRecord<void> {
    for (const row of rows) {
      yield undefined;
      const id = row['Id'];
      if (!mayBeAnId(id) || this.known.has(idKey(id))) continue;
      this.known.add(idKey(id));
      this.notMasked?.hold(people.objectApiName, [row]);
      let masked: Row | undefined;
      const written = (field: string): string | null => {
        masked ??= this.reads.engine.anonymizeAhead(row, overTheName(people, row), people.lengths);
        const value = masked[field];
        return value === null || value === undefined ? null : String(value);
      };
      const { own } = people;
      if (own) {
        const { first, last } = own;
        if (first !== undefined && last !== undefined) {
          for (const field of [first, ...own.others]) {
            const other = field === first ? {} : { other: true as const };
            this.names.addPerson({ id, first: row[field], last: row[last], ...other }, () => ({
              first: written(field),
              last: written(last),
            }));
          }
        }
        for (const field of own.whole) {
          const isNamedThere = field !== 'Name';
          this.names.addWhole(id, row[field], () => written(field), { isNamedThere });
        }
        continue;
      }
      const last = row['LastName'];
      for (const first of ['FirstName', ...people.others]) {
        this.names.addPerson(
          { id, first: row[first], last, ...(first === 'FirstName' ? {} : { other: true }) },
          () => ({ first: written(first), last: written('LastName') }),
        );
      }
      for (const field of people.beside) {
        this.names.addWhole(id, row[field], () => written(field), { isNamedThere: true });
      }
    }
  }

  /**
   * The rows of ids, a statement's worth at a time.
   *
   * @param refused - Where an object the org refuses is noted, as {@link asked} says.
   * @throws StoppedShort when the run is to make no call more before the last.
   */
  private async inParts(
    objectApiName: string,
    ids: readonly string[],
    statement: (part: readonly string[]) => string,
    refused = this.refusedObjects,
  ): Promise<Row[]> {
    const { conn, asked, halted } = this.reads;
    const rows: Row[] = [];
    for (let at = 0; at < ids.length; at += IDS_PER_READ) {
      if (halted?.() === true) throw new StoppedShort();
      const soql = statement(ids.slice(at, at + IDS_PER_READ));
      const read = await this.asked(
        objectApiName,
        () =>
          rowsById(conn, objectApiName, soql).finally(() =>
            asked?.(`${this.reads.about} query ${objectApiName}`),
          ),
        refused,
      );
      if (!read) break;
      rows.push(...read);
    }
    return rows;
  }

  /**
   * What a read answers, asked again on a failure that may pass; undefined for
   * one the org refuses, of an object not asked for again.
   *
   * @param refused - Where that object is noted: a case whose account the user
   *   does not see gives its other lookups all the same.
   * @throws StoppedShort when the run was stopped as it was asked again; the
   *   failure itself, when it may be gone by the next run.
   */
  private async asked<T>(
    objectApiName: string,
    read: () => Promise<T>,
    refused = this.refusedObjects,
  ): Promise<T | undefined> {
    if (refused.has(objectApiName)) return undefined;
    const { about, log, halted } = this.reads;
    const stopped = (): boolean => halted?.() === true;
    try {
      return await askedAgain(read, stopped);
    } catch (err: unknown) {
      if (mayPassByTheNextRun(err)) {
        if (stopped()) throw new StoppedShort();
        throw err;
      }
      refused.add(objectApiName);
      log(
        `[WARN] ${about}: ${objectApiName} was not read for whom the texts are about, whose ` +
          `name may stay in them: ${extractErrorMessage(err)}`,
      );
      return undefined;
    }
  }
}
