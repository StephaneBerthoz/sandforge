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
 * case was opened under is taken as the case is written, for the texts after
 * it.
 *
 * Nothing of a name leaves it: what it reports is counts, objects and codes.
 */

import type { NamesInTexts, SyncObjectConfig } from '@sandforge/shared';
import { askedAgain, pagesAskedAgain } from '../../core/common/passingFailure.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import { codeOf } from '../dataops/maskingVerification.js';
import { namesInTextsOf } from '../dataops/namesInTexts.js';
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
  describe(
    objectApiName: string,
  ): Promise<{ fields: ReadonlyArray<{ name: string; queryable?: boolean }> }>;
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
}

/** The generators a name of a person or of a company is written with. */
const NAME_GENERATORS: ReadonlySet<string> = new Set(['firstName', 'lastName', 'companyName']);

/** The names of one run: see the module's comment. */
export class SyncNames {
  private readonly names: RunNames;

  /** The objects whose names could not be read ahead, with why. */
  private readonly unread: NonNullable<NamesInTexts['unread']> = [];

  /** The requests that read them ahead, none before {@link readAhead}. */
  private requests: number | undefined;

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
  ): NameFields & { byName: ReadonlyMap<string, SyncAnonymizedField> } {
    const named = fields.filter(
      ({ treatment }) => typeof treatment === 'object' && NAME_GENERATORS.has(treatment.generator),
    );
    return {
      ...nameFieldsOf({
        objectApiName,
        selected: named.map(({ name }) => name),
        fields: named.map(({ name }) => ({ name, type: 'string' })),
      }),
      byName: new Map(named.map((field) => [field.name, field])),
    };
  }

  /** Take the names of an object's rows, as the source holds them, once each. */
  private take(
    config: SyncObjectConfig,
    { person, company, whole, byName }: ReturnType<SyncNames['fieldsOf']>,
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
      const now = field ? this.written(field, value) : null;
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
        this.names.addWhole(id, readFor(source, field), () => writtenFor(source, field));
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
    let requests = 0;
    for (const { config, fields } of objects) {
      if (stopped()) break;
      const { objectApiName } = config;
      try {
        const named = this.fieldsOf(config, await askedAgain(fields, stopped));
        const { person, company, whole } = named;
        if (!person && !(company && objectApiName === 'Account')) continue;
        const described = await askedAgain(() => {
          requests++;
          return source.describe(assertSoqlIdentifier(objectApiName));
        }, stopped);
        const shown = new Map(
          described.fields.flatMap(({ name, queryable }) =>
            queryable === false ? [] : [[name.toLowerCase(), name] as const],
          ),
        );
        /** The source's field a target field is written from, when the source shows it. */
        const from = (name: string | undefined): string | undefined => {
          const read = name && fieldReadFor(config.fieldMappings, name);
          return read ? shown.get(read.toLowerCase()) : undefined;
        };
        const pair = person && [from(person.first), from(person.middle), from(person.last)];
        const both = pair?.[0] !== undefined && pair[2] !== undefined;
        const ofCompany = objectApiName === 'Account' ? from(company) : undefined;
        if (!both && ofCompany === undefined) continue;
        const marks = objectApiName === 'Contact' ? [shown.get('ispersonaccount')] : [];
        const select = [
          ...new Set(
            ['Id', ...(both ? pair : []), ofCompany, ...whole.map(from), ...marks].filter(
              (name) => name !== undefined,
            ),
          ),
        ];
        const counted: SyncNamesSource = {
          describe: source.describe,
          query: (soql) => (requests++, source.query(soql)),
          queryMore: (url) => (requests++, source.queryMore(url)),
        };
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
        this.unread.push({ objectApiName, code: codeOf(err) });
      }
    }
    this.requests = requests;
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
    for (const source of sources) this.names.tie(source);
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
