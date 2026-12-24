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
 * account names whole, an assistant or a spouse, is read with it; the name a
 * case was opened under is taken as the case is written, for the texts about
 * it after it.
 *
 * The records a text's row points at that the run did not read, a case that
 * did not change under a comment that did, are read by their ids before the
 * row is anonymized ({@link SyncNames.parentsOf}).
 *
 * Nothing of a name leaves it: what it reports is counts, objects and codes.
 */

import type { NamesInTexts, SyncObjectConfig } from '@sandforge/shared';
import { askedAgain, pagesAskedAgain } from '../../core/common/passingFailure.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { isTypedByASender, recordsOfTheMessage } from '../dataops/everyPersonalField.js';
import { codeOf } from '../dataops/maskingVerification.js';
import { namesInTextsOf } from '../dataops/namesInTexts.js';
import {
  ParentsOfTexts,
  type LookupOfTexts,
  type ParentObject,
} from '../dataops/parentsOfTexts.js';
import { idLists, RECORDS_PER_CALL } from '../dataops/RecordRemoval.js';
import { RunNames } from '../dataops/runNames.js';
import type { NamesAround } from '../dataops/textRedaction.js';
import { nameFieldsOf, namesStatement, type NameFields } from '../forge/namesOfTheRun.js';
import { cursorPages, type PagedQuerySource } from '../forge/queryAllPages.js';
import { fieldReadFor, mapFields, valueReadFor } from './FieldMapping.js';
import type { SyncAnonymizedField } from './syncAnonymization.js';
import { sourceReadWhere } from './SyncDelta.js';

type Row = Readonly<Record<string, unknown>>;

/** What the names are read through: the source's describes and its queries. */
export interface SyncNamesSource extends PagedQuerySource<Record<string, unknown>> {
  describe(objectApiName: string): Promise<{
    /** What the ids of its records begin with. */
    keyPrefix?: string | null;
    fields: ReadonlyArray<{ name: string; queryable?: boolean }>;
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

/** The generators a name of a person or of a company is written with. */
const NAME_GENERATORS: ReadonlySet<string> = new Set(['firstName', 'lastName', 'companyName']);

/** The source's field a target field is written from, among those the source shows. */
function sourceFieldOf(
  { fieldMappings }: SyncObjectConfig,
  shown: ReadonlyMap<string, string>,
): (name: string | undefined) => string | undefined {
  return (name) => {
    const read = name && fieldReadFor(fieldMappings, name);
    return read ? shown.get(read.toLowerCase()) : undefined;
  };
}

/** The names of one run: see the module's comment. */
export class SyncNames {
  private readonly names: RunNames;

  /** The objects whose names could not be read ahead, with why. */
  private readonly unread: NonNullable<NamesInTexts['unread']> = [];

  /** The requests that read them, none before {@link readAhead}. */
  private requests: number | undefined;

  /** The objects of the run, by name: see {@link Opened}. */
  private readonly objects = new Map<string, Opened>();

  /** The fields the source shows of an object, by their name in lower case, once asked. */
  private readonly shown = new Map<
    string,
    { fields: ReadonlyMap<string, string>; keyPrefix?: string | null }
  >();

  /** Reads the records the texts' rows point at: set by {@link readAhead}. */
  private parents: ParentsOfTexts | undefined;

  /**
   * @param written - What the run writes in a field for a value: a name in a
   *   text is the one written on the record.
   */
  constructor(
    private readonly written: (field: SyncAnonymizedField, value: unknown) => unknown,
    most?: number,
  ) {
    this.names = new RunNames(most);
  }

  /** Which of an object's anonymized fields hold names, by their target names. */
  private fieldsOf(
    { objectApiName }: SyncObjectConfig,
    fields: readonly SyncAnonymizedField[],
  ): Named {
    const named = fields.filter(
      ({ treatment }) => typeof treatment === 'object' && NAME_GENERATORS.has(treatment.generator),
    );
    return {
      ...nameFieldsOf({
        objectApiName,
        selected: named.map(({ name }) => name),
        fields: named.map(({ name }) => ({ name, type: 'string' })),
        // One of the two names may be the key the write matches on, written as read.
        unselected: ['FirstName', 'LastName'].filter(
          (name) => !named.some((one) => one.name === name),
        ),
      }),
      byName: new Map(named.map((field) => [field.name, field])),
    };
  }

  /** Take the names of an object's rows, as the source holds them, once each. */
  private take(
    config: SyncObjectConfig,
    { person, company, whole, byName }: Named,
    sources: readonly Row[],
  ): void {
    if (!person && !company && whole.length === 0) return;
    const { fieldMappings, excludedFields } = config;
    const readFor = (source: Row, name: string): unknown =>
      valueReadFor(source, fieldMappings, name);
    /** What the run writes for a field: of the value its mapping gives it. */
    const writtenFor = (source: Row, name: string): string | null => {
      const field = byName.get(name);
      // A field left out of the write is still read: its value takes the
      // pseudonym it has anywhere else.
      const value = mapFields(source, fieldMappings, excludedFields)[name] ?? readFor(source, name);
      const now = field ? this.written(field, value) : value;
      return typeof now === 'string' && now !== '' ? now : null;
    };
    for (const source of sources) {
      const id = String(source['Id'] ?? '');
      // The contact the platform makes of a person account: the account is the person.
      if (id === '' || (config.objectApiName === 'Contact' && source['IsPersonAccount'] === true)) {
        continue;
      }
      if (person) {
        const { first, last, middle } = person;
        this.names.addPerson(
          {
            id,
            first: readFor(source, first),
            last: readFor(source, last),
            ...(middle ? { middle: readFor(source, middle) } : {}),
          },
          () => ({ first: writtenFor(source, first), last: writtenFor(source, last) }),
        );
      }
      // A person account's `Name` is the person's, which the org composes.
      if (company && !(config.objectApiName === 'Account' && source['LastName'])) {
        this.names.addCompany(id, readFor(source, company), () => writtenFor(source, company));
      }
      for (const field of whole) {
        const written = (): string | null => writtenFor(source, field);
        if (isTypedByASender(field)) {
          this.names.addSender(recordsOfTheMessage(source), readFor(source, field), written);
        } else this.names.addWhole(id, readFor(source, field), written);
      }
    }
  }

  /**
   * Read the names of the run's objects ahead of its first write: people by
   * two fields, and the accounts. A read whose failure may pass is asked
   * again, from the last row it gave; one the source refuses is kept, for the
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
    for (const { config, fields, lookups } of objects) {
      if (stopped()) break;
      const { objectApiName } = config;
      try {
        const named = this.fieldsOf(config, await askedAgain(fields, stopped));
        this.objects.set(objectApiName, { config, named, lookups: (await lookups?.()) ?? [] });
        const { person, company, whole } = named;
        if (!person && !(company && objectApiName === 'Account')) continue;
        const shown = await askedAgain(() => this.shownOf(objectApiName, counted), stopped);
        const from = sourceFieldOf(config, shown.fields);
        const pair = person && [from(person.first), from(person.middle), from(person.last)];
        const both = pair?.[0] !== undefined && pair[2] !== undefined;
        const ofCompany = from(company);
        if (!both && ofCompany === undefined) continue;
        const marks = objectApiName === 'Contact' ? [shown.fields.get('ispersonaccount')] : [];
        const select = [
          ...new Set(
            ['Id', ...(both ? pair : []), ofCompany, ...whole.map(from), ...marks].filter(
              (name) => name !== undefined,
            ),
          ),
        ];
        // One past the bound: the run says it met it.
        const statement = (afterId?: string): string =>
          namesStatement(
            objectApiName,
            select,
            sourceReadWhere(config.where, undefined),
            this.names.most + 1,
            afterId,
          );
        const pages = pagesAskedAgain(
          (afterId) => cursorPages(counted, statement(afterId)),
          stopped,
        );
        for await (const page of pages) {
          if (stopped()) break;
          this.take(config, named, page);
        }
      } catch (err: unknown) {
        this.miss(objectApiName, err);
      }
    }
  }

  private count(): void {
    this.requests = (this.requests ?? 0) + 1;
  }

  /** Keep, for the run to say, an object the source refused a read of. */
  private miss(objectApiName: string, err: unknown): void {
    if (this.unread.some((each) => each.objectApiName === objectApiName)) return;
    this.unread.push({ objectApiName, code: codeOf(err) });
  }

  /** What the source shows of an object, asked once. */
  private async shownOf(
    objectApiName: string,
    source: SyncNamesSource,
  ): Promise<{ fields: ReadonlyMap<string, string>; keyPrefix?: string | null }> {
    const known = this.shown.get(objectApiName);
    if (known) return known;
    const { fields, keyPrefix } = await source.describe(objectApiName);
    const shown = {
      fields: new Map(
        fields.flatMap(({ name, queryable }) =>
          queryable === false ? [] : [[name.toLowerCase(), name] as const],
        ),
      ),
      ...(keyPrefix ? { keyPrefix } : {}),
    };
    this.shown.set(objectApiName, shown);
    return shown;
  }

  /**
   * How the records of an object are read by their ids: their lookups at the
   * objects of the run that hold a company, and the names they hold, but for
   * an object whose names are read ahead. Undefined where that is nothing.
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
    const ahead = named.person !== undefined || objectApiName === 'Account';
    const wanted = [
      ...(ahead ? [] : [named.company, ...named.whole]),
      ...links.map(({ field }) => field),
    ].filter((name) => name !== undefined);
    if (wanted.length === 0) return undefined;
    const { fields, keyPrefix } = await this.shownOf(objectApiName, source);
    const columns = wanted.map(sourceFieldOf(config, fields)).filter((name) => name !== undefined);
    if (columns.length === 0) return undefined;
    const select = [...new Set(['Id', ...columns])].join(', ');
    return {
      ...(keyPrefix ? { prefix: keyPrefix } : {}),
      atOnce: RECORDS_PER_CALL,
      read: async (ids) => {
        const rows: Row[] = [];
        const statement = `SELECT ${select} FROM ${assertSoqlIdentifier(objectApiName)} WHERE Id IN (${idLists(ids)[0]})`;
        for await (const page of cursorPages(source, statement)) rows.push(...page);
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
   */
  async parentsOf({ objectApiName }: SyncObjectConfig, sources: readonly Row[]): Promise<void> {
    const opened = this.objects.get(objectApiName);
    if (!opened || !this.parents || sources.length === 0) return;
    const { fieldMappings } = opened.config;
    await this.parents.readFor(
      sources,
      opened.lookups.map(({ field, objects }) => ({
        field: fieldReadFor(fieldMappings, field) ?? field,
        objects: objects.filter((name) => this.objects.has(name)),
      })),
    );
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

  /** What the run says of them: nothing when it held no name and missed none. */
  report(): { namesInTexts?: NamesInTexts } {
    return namesInTextsOf(this.names, this.unread, this.requests);
  }
}
