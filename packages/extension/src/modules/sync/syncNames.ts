/**
 * The names a Sync run that anonymizes reads its texts for, besides those of
 * each row: the people and the companies of its other records (`RunNames`),
 * each with the pseudonym the run gives the same value.
 *
 * They are read once the run has a record to write, before the first of them,
 * `Id` and the name fields alone: an account's note goes in before the contact
 * it names is read. Under the
 * object's own filter and no watermark: a delta run writes a text that
 * changed, and reads nothing of the people who did not. What a contact or an
 * account names whole, an assistant or a spouse, is read with it. So is the
 * name whoever wrote in gave, a case's and an email's, with the address that
 * says whether it is their own, where the run writes the object.
 *
 * The records a text's row points at that the run did not read, a case that
 * did not change under a comment that did, are read by their ids before the
 * row is anonymized ({@link SyncNames.parentsOf}). So are the people it points
 * at, and those tied to it, whom the run does not copy, and the companies of
 * the accounts it points at (`SyncPeople`).
 *
 * Nothing of a name leaves it: what it reports is counts, objects and codes.
 */

import type { NamesInTexts, SyncObjectConfig } from '@sandforge/shared';
import {
  askedAgain,
  mayPassByTheNextRun,
  pagesAskedAgain,
} from '../../core/common/passingFailure.js';
import {
  atOnce,
  lettingOthersAnswer,
  type RecordByRecord,
} from '../../core/common/recordByRecord.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import {
  ABOUT_A_MESSAGE,
  addressOfASender,
  isTypedByASender,
  recordsOfTheMessage,
} from '../dataops/everyPersonalField.js';
import { hiddenNamesOf, NAME_HIDDEN } from '../dataops/hiddenNames.js';
import { codeOf } from '../dataops/maskingVerification.js';
import { namesInTextsOf } from '../dataops/namesInTexts.js';
import {
  LOOKUP_NOT_VISIBLE,
  ParentsOfTexts,
  type LookupOfTexts,
  type ParentObject,
} from '../dataops/parentsOfTexts.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { peopleNamedBy } from '../dataops/peoplePointedAt.js';
import { mayBeAnId, RunNames } from '../dataops/runNames.js';
import type { NamesAround } from '../dataops/textRedaction.js';
import {
  addressesBeside,
  columnsOf,
  nameFieldsOf,
  namesStatement,
  type NameFields,
} from '../forge/namesOfTheRun.js';
import { cursorPages, type PagedQuerySource } from '../forge/queryAllPages.js';
import { fieldHeldFor, fieldsOfFormulaFor, mapFields, valueOf } from './FieldMapping.js';
import type { SyncAnonymizedField } from './syncAnonymization.js';
import { sourceReadWhere } from './SyncDelta.js';
import { SyncPeople, type SyncPeopleField } from './syncPeople.js';
import type { NamesLacking } from './textsLeftOut.js';

type Row = Readonly<Record<string, unknown>>;

/** What the names are read through: the source's describes and its queries. */
export interface SyncNamesSource extends PagedQuerySource<Record<string, unknown>> {
  describe(objectApiName: string): Promise<{
    /** What the ids of its records begin with. */
    keyPrefix?: string | null;
    fields: ReadonlyArray<SyncPeopleField & { filterable?: boolean }>;
  }>;
}

/** The part of a connection to the source its names are read through. */
export interface SyncNamesConnection {
  describe: SyncNamesSource['describe'];
  // jsforce answers a thenable `Query`, no promise.
  query(soql: string): PromiseLike<{ records: unknown[]; done: boolean; nextRecordsUrl?: string }>;
  queryMore(
    url: string,
  ): PromiseLike<{ records: unknown[]; done: boolean; nextRecordsUrl?: string }>;
}

/** The names of the source, read through a connection to it. */
export function syncNamesOf(conn: SyncNamesConnection): SyncNamesSource {
  type Page = Awaited<ReturnType<SyncNamesSource['query']>>;
  return {
    describe: async (objectApiName) => conn.describe(objectApiName),
    query: async (soql) => (await conn.query(soql)) as Page,
    queryMore: async (url) => (await conn.queryMore(url)) as Page,
  };
}

/** An object of the run, with the fields the run anonymizes of it. */
export interface SyncNamedObject {
  config: SyncObjectConfig;
  /** Chosen on the target's describe; throws when the target gives none. */
  fields: () => Promise<readonly SyncAnonymizedField[]>;
  /** Which of a person's first and last name that describe does not list (`hiddenNamesOf`). */
  hiddenNames?: () => Promise<readonly string[]>;
  /** The object's lookups, by their target names, as that describe gives them. */
  lookups?: () => Promise<readonly LookupOfTexts[]>;
}

/** What the run knows of one of its objects, once its names were asked for. */
interface Opened {
  config: SyncObjectConfig;
  named: Named;
  lookups: readonly LookupOfTexts[];
}

/** The fields of an object that hold the names looked for, by their target names. */
type Named = NameFields & { byName: ReadonlyMap<string, SyncAnonymizedField> };

/** What the source shows of an object. */
interface Shown {
  /** Its fields, by their name in lower case. */
  fields: ReadonlyMap<string, string>;
  /** Those a statement may read its records by: not one the org keeps encrypted. */
  filterable: ReadonlySet<string>;
  keyPrefix?: string | null;
}

/** The generators a name of a person or of a company is written with. */
const NAME_GENERATORS: ReadonlySet<string> = new Set([
  'firstName',
  'lastName',
  'fullName',
  'companyName',
]);

/** The platform's objects whose records are companies and people, whether an org describes them or not. */
const HOLDS_NAMES: ReadonlySet<string> = new Set(['Account', 'Contact', 'Lead', 'User']);

/** The lookups at whoever a text is about that every org has: not shown, they are hidden from the user. */
const LINKS_OF_EVERY_ORG: ReadonlySet<string> = new Set([
  'AccountId',
  'ContactId',
  'ParentId',
  'RelatedToId',
  'WhatId',
  'WhoId',
]);

/**
 * The source's field that holds the name a target field is given, among those
 * the source shows: its own where a constant or a formula writes the target's,
 * for its texts say that one (`fieldHeldFor`).
 */
function sourceFieldOf(
  { fieldMappings }: SyncObjectConfig,
  shown: ReadonlyMap<string, string>,
): (name: string | undefined) => string | undefined {
  return (name) => (name ? shown.get(fieldHeldFor(fieldMappings, name).toLowerCase()) : undefined);
}

/** The source's fields a formula writes those target fields from, of those it shows. */
function readByFormulas(
  { fieldMappings }: SyncObjectConfig,
  shown: ReadonlyMap<string, string>,
  names: ReadonlyArray<string | undefined>,
): Array<string | undefined> {
  return names
    .flatMap((name) => (name ? fieldsOfFormulaFor(fieldMappings, name) : []))
    .map((name) => shown.get(name.toLowerCase()));
}

/** The platform's fields that hold a name, as it writes them: a mapping may write another case. */
const NAMES_OF_THE_PLATFORM = ['FirstName', 'LastName', 'Name', 'SuppliedName', 'FromName'];

/** The target fields a constant writes, which the run does not anonymize: one may be a name's. */
function writtenByAConstant({ fieldMappings }: SyncObjectConfig): string[] {
  const asThePlatform = (field: string): string =>
    NAMES_OF_THE_PLATFORM.find((name) => name.toLowerCase() === field.toLowerCase()) ?? field;
  return fieldMappings.flatMap(({ type, targetField }) =>
    type === 'constant' ? [asThePlatform(targetField)] : [],
  );
}

/** Why the names of an object are not read where its user does not see one of their two fields. */
const NAMES_HIDDEN = Object.assign(new Error('A first or a last name is hidden from the user.'), {
  errorCode: NAME_HIDDEN,
});

/**
 * Whether the source hides from its user the first or the last name of the
 * people the run copies, whichever of its fields a mapping reads it in.
 */
function hidesAName(
  objectApiName: string,
  from: (name: string | undefined) => string | undefined,
): boolean {
  const shown = ['FirstName', 'LastName', 'IsPersonAccount'].filter((name) => from(name));
  return hiddenNamesOf(objectApiName, shown).length > 0;
}

/** The names of one run: see the module's comment. */
export class SyncNames {
  private readonly names: RunNames;

  /** The objects whose names could not be read ahead, with why. */
  private readonly unread: NonNullable<NamesInTexts['unread']> = [];

  /** Of these, those that failed for a reason that may be gone by the next run. */
  private readonly passing = new Set<string>();

  /**
   * The objects one of the orgs did not describe that hold no name read
   * ahead, with why: missed only once a text's row points at one of their
   * records ({@link parentsOf}).
   */
  private readonly undescribed = new Map<string, unknown>();

  /** The names every text is read for that were not read ahead. */
  private lackedByAll: NamesLacking | undefined;

  /**
   * The objects whose records the source gave without what they point at, or
   * that an org did not describe: whom a text about one of them is about is
   * not known.
   */
  private readonly untold = new Set<string>();

  /** The requests that read them, none before {@link readAhead}. */
  private requests: number | undefined;

  /** The objects whose names were read ahead, each with whether its own filter kept records out. */
  private readonly readAheadOf = new Map<string, boolean>();

  /** The objects the run reads part of the rows its filter keeps of: see {@link readsPartOf}. */
  private readonly inPart = new Set<string>();

  /** The objects of the run, by name: see {@link Opened}. */
  private readonly objects = new Map<string, Opened>();

  /** The fields the source shows of an object, by their name in lower case, once asked. */
  private readonly shown = new Map<string, Shown>();

  /** Whether the run copies accounts, a person account's name being then its account's. */
  private copiesAccounts = false;

  /** Reads the records the texts' rows point at: set by {@link readAhead}. */
  private parents: ParentsOfTexts | undefined;

  /** Reads the people they point at, those of the run aside: set with it. */
  private people: SyncPeople | undefined;

  /**
   * @param written - What the run writes in a field for a value: a name in a
   *   text is the one written on the record. A whole name is made of what the
   *   record's other fields hold, `valueOf`.
   */
  constructor(
    private readonly written: (
      field: SyncAnonymizedField,
      value: unknown,
      valueOf?: (field: string) => unknown,
    ) => unknown,
    most?: number,
  ) {
    this.names = new RunNames(most);
  }

  /** Which of an object's anonymized fields hold names, by their target names. */
  private fieldsOf(config: SyncObjectConfig, fields: readonly SyncAnonymizedField[]): Named {
    const named = fields.filter(
      ({ treatment }) => typeof treatment === 'object' && NAME_GENERATORS.has(treatment.generator),
    );
    const wholes = new Set(
      named.flatMap(({ name, halves }) => (halves === undefined ? [] : [name])),
    );
    const among = (selected: readonly string[]): NameFields =>
      nameFieldsOf({
        objectApiName: config.objectApiName,
        selected,
        fields: selected.map((name) => ({
          name,
          type: 'string',
          ...(wholes.has(name) ? { namePart: 'wholeName' as const } : {}),
        })),
        // One of the two names may be the key the write matches on, written as read.
        unselected: ['FirstName', 'LastName'].filter((name) => !selected.includes(name)),
      });
    const anonymized = named.map(({ name }) => name);
    return {
      ...among(anonymized),
      // The source's texts say a name all the same where a constant writes over it.
      ...among([...new Set([...anonymized, ...writtenByAConstant(config)])]),
      byName: new Map(named.map((field) => [field.name, field])),
    };
  }

  /** Take the names of an object's rows, as the source holds them, once each. */
  private take(config: SyncObjectConfig, named: Named, sources: readonly Row[]): void {
    atOnce(this.taking(config, named, sources));
  }

  private *taking(
    config: SyncObjectConfig,
    { person, company, whole, byName }: Named,
    sources: readonly Row[],
  ): RecordByRecord<void> {
    if (!person && !company && whole.length === 0) return;
    const { fieldMappings, excludedFields } = config;
    const readFor = (source: Row, name: string): unknown =>
      valueOf(source, fieldHeldFor(fieldMappings, name));
    /** What the run writes for a field: of the value its mapping gives it. */
    const writtenFor = (source: Row, name: string): string | null => {
      const field = byName.get(name);
      // A field left out of the write is still read: its value takes the
      // pseudonym it has anywhere else.
      const mapped = mapFields(source, fieldMappings, excludedFields);
      const held = (of: string): unknown => valueOf(mapped, of) ?? readFor(source, of);
      const now = field ? this.written(field, held(name), held) : held(name);
      return typeof now === 'string' && now !== '' ? now : null;
    };
    for (const source of sources) {
      const id = String(source['Id'] ?? '');
      // The contact the platform makes of a person account: the account is the
      // person, unless the run copies none, and this is where its name is read.
      const ofItsAccount =
        this.copiesAccounts &&
        config.objectApiName === 'Contact' &&
        source['IsPersonAccount'] === true;
      if (id === '' || ofItsAccount) continue;
      if (person) {
        const { first, last, middle, others = [] } = person;
        const held = {
          id,
          first: readFor(source, first),
          last: readFor(source, last),
          ...(middle ? { middle: readFor(source, middle) } : {}),
        };
        this.names.addPerson(held, () => ({
          first: writtenFor(source, first),
          last: writtenFor(source, last),
        }));
        for (const other of others) {
          this.names.addPerson({ ...held, first: readFor(source, other), other: true }, () => ({
            first: writtenFor(source, other),
            last: writtenFor(source, last),
          }));
        }
      }
      // A person account's `Name` is the person's, which the org composes.
      if (company && !(config.objectApiName === 'Account' && source['LastName'])) {
        this.names.addCompany(id, readFor(source, company), () => writtenFor(source, company));
      }
      for (const field of whole) {
        const written = (): string | null => writtenFor(source, field);
        if (isTypedByASender(field)) {
          const address = readFor(source, addressOfASender(field) ?? '');
          this.names.addSender(
            recordsOfTheMessage(source),
            readFor(source, field),
            written,
            address,
          );
        } else {
          const isNamedThere = field !== 'Name';
          this.names.addWhole(id, readFor(source, field), written, { isNamedThere });
        }
      }
      yield undefined;
    }
  }

  /**
   * Read the names of the run's objects ahead of its first write: people by
   * two fields or by their record's `Name`, the accounts, and whoever wrote in.
   * A read whose failure may pass is asked again, from the last row it gave; one the source refuses is kept, for the
   * run to say ({@link report}), and the run goes on without those names.
   *
   * @param stopped - Whether the run was cancelled.
   */
  async readAhead(
    objects: readonly SyncNamedObject[],
    source: SyncNamesSource,
    stopped: () => boolean,
  ): Promise<void> {
    this.requests = 0;
    this.copiesAccounts = objects.some(({ config }) => config.objectApiName === 'Account');
    const counted: SyncNamesSource = {
      describe: (name) => (this.count(), source.describe(assertSoqlIdentifier(name))),
      query: (soql) => (this.count(), source.query(soql)),
      queryMore: (url) => (this.count(), source.queryMore(url)),
    };
    this.parents = new ParentsOfTexts(
      this.names,
      (objectApiName) => this.openParent(objectApiName, counted),
      (objectApiName, err) => this.miss(objectApiName, err),
      stopped,
    );
    const people = (this.people = new SyncPeople(
      {
        names: this.names,
        source: counted,
        written: this.written,
        refused: (objectApiName, err) => this.miss(objectApiName, err),
        stopped,
      },
      this.names.most,
    ));
    for (const { config, fields, hiddenNames, lookups } of objects) {
      if (stopped()) break;
      const { objectApiName } = config;
      let named: Named;
      try {
        named = this.fieldsOf(config, await askedAgain(fields, stopped));
        this.objects.set(objectApiName, { config, named, lookups: (await lookups?.()) ?? [] });
        // Written as read, the name of an account is on its copy as it is.
        if (objectApiName === 'Account' && !named.company) people.lookForNoCompany();
      } catch (err: unknown) {
        if (await this.namesPeople(objectApiName, counted)) {
          this.miss(objectApiName, err);
          people.gaveUp(objectApiName, err);
          this.lackedByAll = 'companies';
        } else this.undescribed.set(objectApiName, err);
        continue;
      }
      try {
        const { person, company, whole, own } = named;
        const addresses = addressesBeside(whole);
        const ofPeople =
          person !== undefined ||
          own !== undefined ||
          (company !== undefined && objectApiName === 'Account');
        // Both hidden in the target, neither is a field the run anonymizes.
        const unnamed = !person && ((await hiddenNames?.()) ?? []).length === 2;
        if (!ofPeople && !unnamed && addresses.length === 0) continue;
        const shown = await askedAgain(() => this.shownOf(objectApiName, counted), stopped);
        const from = sourceFieldOf(config, shown.fields);
        if (unnamed || (person && hidesAName(objectApiName, from))) {
          await this.tellHidden(config, counted, stopped);
        }
        const pair = person && [from(person.first), from(person.middle), from(person.last)];
        const both = pair?.[0] !== undefined && pair[2] !== undefined;
        const ofCompany = ofPeople ? from(company) : undefined;
        const gave = addresses.map(from).filter((name) => name !== undefined);
        if (!both && !from(own) && ofCompany === undefined && gave.length === 0) continue;
        const marks = objectApiName === 'Contact' ? [shown.fields.get('ispersonaccount')] : [];
        const about =
          gave.length > 0
            ? ABOUT_A_MESSAGE.map((name) => shown.fields.get(name.toLowerCase()))
            : [];
        const names = [
          ...(both ? columnsOf(person) : []),
          ofPeople ? company : undefined,
          ...whole,
        ];
        const select = [
          ...new Set(
            [
              'Id',
              ...(both ? columnsOf(person).map(from) : []),
              ofCompany,
              ...whole.map(from),
              ...readByFormulas(config, shown.fields, names),
              ...gave,
              ...about,
              ...marks,
            ].filter((name) => name !== undefined),
          ),
        ];
        const where = sourceReadWhere(config.where, undefined);
        // Of the messages, those someone signed: a delta run asks at each of its passes.
        const signed = ofPeople ? undefined : from(whole.find((name) => isTypedByASender(name)));
        const filter =
          signed !== undefined && shown.filterable.has(signed)
            ? [...(where ? [`(${where})`] : []), `${signed} != null`].join(' AND ')
            : where;
        // One past the bound: the run says it met it.
        const statement = (afterId?: string): string =>
          namesStatement(objectApiName, select, filter, this.names.most + 1, afterId);
        const pages = pagesAskedAgain(
          (afterId) => cursorPages(counted, statement(afterId)),
          stopped,
        );
        let rows = 0;
        for await (const page of pages) {
          if (stopped()) break;
          this.readAheadOf.set(objectApiName, Boolean(config.where?.trim()));
          await lettingOthersAnswer(this.taking(config, named, page));
          if (both) people.hold(objectApiName, page);
          else if (ofCompany !== undefined) people.holdCompanies(page);
          rows += page.length;
        }
        if (rows > this.names.most) this.names.leftOut(named);
        else if (!config.where?.trim() && !stopped()) {
          if (both) people.holdTable(objectApiName);
          else if (ofCompany !== undefined) people.holdCompanies('all');
        }
      } catch (err: unknown) {
        this.miss(objectApiName, err);
        people.gaveUp(objectApiName, err);
        if (named.company !== undefined) this.lackedByAll = 'companies';
        else this.lackedByAll ??= 'people';
      }
    }
    // Written as it is read, a text goes in before the record that points at
    // whom it names. Of the few rows that changed, whom they point at is read
    // with them alone.
    if (this.inPart.size > 0) return;
    await people.readAhead(
      [...this.objects.values()].filter(({ config }) => !config.where?.trim()),
    );
  }

  /**
   * Keep, for the run to say, an object whose first or last names are hidden
   * from the user, once the source answers one record the run reads: a person
   * account, of the accounts.
   */
  private async tellHidden(
    { objectApiName, where }: SyncObjectConfig,
    source: SyncNamesSource,
    stopped: () => boolean,
  ): Promise<void> {
    const filter = [
      sourceReadWhere(where, undefined),
      objectApiName === 'Account' ? 'IsPersonAccount = true' : undefined,
    ].flatMap((part) => (part ? [part] : []));
    const statement = namesStatement(
      objectApiName,
      ['Id'],
      filter.length > 1 ? filter.map((part) => `(${part})`).join(' AND ') : filter[0],
      1,
    );
    const { records } = await askedAgain(() => source.query(statement), stopped);
    if (records.length === 0) return;
    this.miss(objectApiName, NAMES_HIDDEN);
    this.people?.gaveUp(objectApiName, NAMES_HIDDEN);
    this.lackedByAll ??= 'people';
  }

  private count(): void {
    this.requests = (this.requests ?? 0) + 1;
  }

  /** Keep, for the run to say, an object the source refused a read of. */
  private miss(objectApiName: string, err: unknown): void {
    if (this.unread.some((each) => each.objectApiName === objectApiName)) return;
    this.unread.push({ objectApiName, code: codeOf(err) });
    if (mayPassByTheNextRun(err)) this.passing.add(objectApiName);
  }

  /**
   * Whether an object the target did not describe holds names a text may
   * say: an account's, or a person's by two fields, as the source shows them.
   */
  private async namesPeople(objectApiName: string, source: SyncNamesSource): Promise<boolean> {
    if (HOLDS_NAMES.has(objectApiName)) return true;
    try {
      const { fields } = await this.shownOf(objectApiName, source);
      const shown = [...fields.values()];
      return (
        nameFieldsOf({
          objectApiName,
          selected: shown,
          fields: shown.map((name) => ({ name, type: 'string' })),
        }).person !== undefined
      );
    } catch {
      return false;
    }
  }

  /** What the source shows of an object, asked once. */
  private async shownOf(objectApiName: string, source: SyncNamesSource): Promise<Shown> {
    const known = this.shown.get(objectApiName);
    if (known) return known;
    const { fields, keyPrefix } = await source.describe(objectApiName);
    const shown = {
      fields: new Map(
        fields.flatMap(({ name, queryable }) =>
          queryable === false ? [] : [[name.toLowerCase(), name] as const],
        ),
      ),
      filterable: new Set(fields.flatMap((field) => (field.filterable ? [field.name] : []))),
      ...(keyPrefix ? { keyPrefix } : {}),
    };
    this.shown.set(objectApiName, shown);
    return shown;
  }

  /**
   * How the records of an object are read by their ids: their lookups at the
   * objects of the run that hold a company and at people, whose names are read
   * with them, and the names they hold, but for an object whose names are read
   * ahead. Undefined where that is nothing.
   */
  private async openParent(
    objectApiName: string,
    source: SyncNamesSource,
  ): Promise<ParentObject | undefined> {
    const opened = this.objects.get(objectApiName);
    if (!opened) return undefined;
    const { config, named, lookups } = opened;
    const links = lookups.filter(({ objects }) =>
      objects.some((name) => this.objects.get(name)?.named.company !== undefined),
    );
    const atPeople = lookups.filter(
      ({ field, objects }) => peopleNamedBy({ name: field, referenceTo: objects }).length > 0,
    );
    const ahead =
      named.person !== undefined || named.own !== undefined || objectApiName === 'Account';
    const wanted = [
      ...(ahead ? [] : [named.company, ...named.whole, ...addressesBeside(named.whole)]),
      ...[...links, ...atPeople].map(({ field }) => field),
    ].filter((name) => name !== undefined);
    if (wanted.length === 0) return undefined;
    const { fields, keyPrefix } = await this.shownOf(objectApiName, source);
    const from = sourceFieldOf(config, fields);
    const columns = [...wanted.map(from), ...readByFormulas(config, fields, wanted)].filter(
      (name) => name !== undefined,
    );
    if (links.some(({ field }) => LINKS_OF_EVERY_ORG.has(field) && from(field) === undefined)) {
      this.miss(objectApiName, LOOKUP_NOT_VISIBLE);
      this.untold.add(objectApiName);
    }
    if (columns.length === 0) return undefined;
    const select = [...new Set(['Id', ...columns])].join(', ');
    return {
      ...(keyPrefix ? { prefix: keyPrefix } : {}),
      atOnce: RECORDS_PER_CALL,
      read: async (ids) => {
        const rows: Row[] = [];
        const statement = `SELECT ${select} FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${idLists(ids)[0]})`;
        for await (const page of cursorPages(source, statement)) rows.push(...page);
        await this.people?.readFor(opened, rows);
        return rows;
      },
      take: (rows) => this.take(config, named, rows),
    };
  }

  /**
   * Read, for the texts of an object's rows, the records they point at that
   * the run did not read: a delta run reads no case that did not change, whose
   * new comment names its account.
   *
   * @param sources - The rows with a text to read, as the source holds them.
   * @param held - Every row of the object the run read, whose names and links
   *   it takes next ({@link of}): one without a text is no record to read again.
   */
  async parentsOf(
    { objectApiName }: SyncObjectConfig,
    sources: readonly Row[],
    held: readonly Row[],
  ): Promise<void> {
    const opened = this.objects.get(objectApiName);
    if (!opened || !this.parents || sources.length === 0) return;
    const { fieldMappings, excludedFields } = opened.config;
    const hidden = opened.lookups.some(
      ({ field, objects }) =>
        LINKS_OF_EVERY_ORG.has(field) &&
        !excludedFields.includes(field) &&
        objects.some((name) => this.objects.has(name)) &&
        !(fieldHeldFor(fieldMappings, field) in sources[0]),
    );
    if (hidden) {
      this.miss(objectApiName, LOOKUP_NOT_VISIBLE);
      this.untold.add(objectApiName);
    }
    await this.missPointedAt(opened, sources);
    await this.parents.readFor(
      sources,
      opened.lookups.map(({ field, objects }) => ({
        field: fieldHeldFor(fieldMappings, field),
        objects: objects.filter((name) => this.objects.has(name)),
      })),
      held,
    );
    await this.people?.readFor(opened, sources, held);
  }

  /**
   * Miss the objects one of the orgs did not describe that a text's row points
   * at: which account their records are on is not known, and the text may
   * name it. One no text's row points at is nothing the run lacks.
   */
  private async missPointedAt({ config, lookups }: Opened, sources: readonly Row[]): Promise<void> {
    if (this.undescribed.size === 0) return;
    for (const { field, objects } of lookups) {
      const read = fieldHeldFor(config.fieldMappings, field);
      const ids = sources.map((source) => source[read]).filter(mayBeAnId);
      if (ids.length === 0) continue;
      for (const objectApiName of objects) {
        const err = this.undescribed.get(objectApiName);
        if (err === undefined) continue;
        const prefix = this.shown.get(objectApiName)?.keyPrefix;
        if (prefix && !ids.some((id) => id.startsWith(prefix))) continue;
        this.undescribed.delete(objectApiName);
        this.miss(objectApiName, err);
        this.untold.add(objectApiName);
      }
    }
  }

  /**
   * What the texts of an object's rows are read for, row by row: the names of
   * the rows themselves are taken first, and what each points at is noted for
   * those that point at it.
   *
   * @param sources - The rows as the source holds them.
   */
  of(
    config: SyncObjectConfig,
    fields: readonly SyncAnonymizedField[],
    sources: readonly Row[],
  ): (row: number) => NamesAround | undefined {
    this.take(config, this.fieldsOf(config, fields), sources);
    if (this.parents) this.parents.note(sources);
    else for (const source of sources) this.names.tie(source);
    return (row) => {
      const source = sources[row];
      return source && !this.names.empty ? this.names.around(source) : undefined;
    };
  }

  /** Whether the source did not give all the names asked of it: a text may still name one of the others. */
  get missing(): boolean {
    return this.unread.length > 0;
  }

  /**
   * The names the texts of a row lack, once the records it points at were
   * read ({@link parentsOf}): those of an object whose names were not read
   * ahead, which any text may say; or whom the row is about, where one of the
   * records it points at was not given, or not what that one points at. The
   * texts about such a row lack them too, a comment on its case. Undefined
   * where the source gave them all. Those of people alone are lacking where
   * it is someone the run does not copy that was not given, and no company.
   */
  lackedBy({ objectApiName }: SyncObjectConfig, source: Row): NamesLacking | undefined {
    if (!this.missing || this.lackedByAll === 'companies') return this.lackedByAll;
    if (this.untold.has(objectApiName)) return 'companies';
    const opened = this.objects.get(objectApiName);
    const aboutOneNotGiven = opened?.lookups.some(({ field, objects }) => {
      const id = source[fieldHeldFor(opened.config.fieldMappings, field)];
      if (!mayBeAnId(id)) return false;
      return this.parents?.lacks(id) === true || objects.some((name) => this.isUntold(name, id));
    });
    if (aboutOneNotGiven !== true) {
      return (opened && this.people?.lacks(opened, source)) ?? this.lackedByAll;
    }
    this.parents?.missedBy(source['Id']);
    return 'companies';
  }

  /** Whether an id is of a record of an object whose records do not say what they point at. */
  private isUntold(objectApiName: string, id: string): boolean {
    if (!this.untold.has(objectApiName)) return false;
    const prefix = this.shown.get(objectApiName)?.keyPrefix;
    return !prefix || id.startsWith(prefix);
  }

  /**
   * Note an object the run reads part of the rows its filter keeps of, those
   * that changed or those before a cap: its names are read in all of them.
   */
  readsPartOf(objectApiName: string): void {
    this.inPart.add(objectApiName);
  }

  /** The objects the source did not give the names of. */
  get unreadObjects(): string[] {
    return this.unread.map(({ objectApiName }) => objectApiName);
  }

  /** Of the objects it did not give the names of, those the next run may be given: see {@link mayPassByTheNextRun}. */
  get missedForNow(): ReadonlySet<string> {
    return this.passing;
  }

  /**
   * What the run says of them: nothing when it held no name and missed none.
   *
   * @param next - What a delta run's next one does of the texts written without an object's names.
   */
  report(next?: (objectApiName: string) => 'again' | 'changed'): { namesInTexts?: NamesInTexts } {
    const unread = this.unread.map((each) => ({
      ...each,
      ...(next ? { next: next(each.objectApiName) } : {}),
    }));
    return namesInTextsOf(this.names, unread, {
      requests: this.requests,
      wholeTables:
        this.people?.beyond === true ||
        [...this.readAheadOf].some(
          ([objectApiName, filtered]) => !filtered || this.inPart.has(objectApiName),
        ),
    });
  }
}
