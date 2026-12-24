/**
 * The names a Forge clone in the mode `everything` reads its texts for: the
 * people and the companies of the whole run (`RunNames`), each with what the
 * run writes on their own record, asked of the run's own anonymizer.
 *
 * They come from the source, before anything is anonymized: from the rows a
 * run that reads everything first holds, or read ahead of the first write by
 * one that writes each object as it reads it — an account's note naming one
 * of its contacts goes in before the contact is read, and a name written
 * then corrected stays in the target's history. Read ahead, the objects that
 * hold a first and a last name, and the accounts, their `Id` and name fields
 * alone; a name held whole — the one a case was opened under — is taken as
 * its record is read, and so are those of a parent fetched from outside the
 * graph.
 *
 * Nothing of a name leaves it: what it reports is counts, objects and codes.
 */

import type { NamesInTexts } from '@sandforge/shared';

import { isPersonNameField } from '../../core/precheck/PIIDetector.js';
import { everythingKindOf, namesSomeoneWhole } from '../dataops/everyPersonalField.js';
import { codeOf } from '../dataops/maskingVerification.js';
import { isRecordId } from '../dataops/RecordRemoval.js';
import { namesInTextsOf } from '../dataops/namesInTexts.js';
import { RUN_NAMES_MOST, RunNames } from '../dataops/runNames.js';
import { isFirstNameField } from '../dataops/shortTextRedaction.js';
import type { NamesAround } from '../dataops/textRedaction.js';
import { askedAgain, pagesAskedAgain } from '../../core/common/passingFailure.js';
import { assertSoqlIdentifier } from '../../core/common/soqlValidator.js';
import type { AnonymizedWrite } from './anonymizedAsWritten.js';
import type {
  ForgeAnonymizationMethods,
  ForgeAnonymizeRequest,
  ForgeRunAnonymization,
  PIIFieldInfo,
} from './ForgeAnonymizer.js';
import type { FieldInfo } from './ForgeExecutor.js';
import { writtenFieldFacts } from './uniquePersonalFields.js';

/** A record as the source holds it. */
type SourceRow = Readonly<Record<string, unknown>>;

/** How a run anonymizes the rows of an object: what it asks its anonymizer with. */
export interface AnonymizedAs {
  objectApiName: string;
  /** The fields anonymized, by their source names. */
  selected: readonly string[];
  /** The same, in the same order, under the names the rows are written by. */
  fields: PIIFieldInfo[];
  methods: ForgeAnonymizationMethods;
}

/** What a run that anonymizes nothing selects. */
export const NO_FIELDS: ForgeRunAnonymization = { fields: {}, methods: {} };

/**
 * How a run anonymizes fields of an object.
 *
 * @param selected - The fields, by their source names.
 * @param described - The object's fields in the source, for their types.
 * @param rename - Source to target field names: a renamed field is anonymized
 *   under the name the row holds it by.
 * @param write - The target's fields, when read: one it holds unique takes a
 *   pseudonym per value.
 */
export function anonymizedAs(
  { classes, methods }: ForgeRunAnonymization,
  objectApiName: string,
  selected: readonly string[],
  described: readonly FieldInfo[],
  rename: Readonly<Record<string, string>>,
  write: Pick<AnonymizedWrite, 'targetFields'> = {},
): AnonymizedAs {
  const byName = new Map(described.map((field) => [field.name, field]));
  return {
    objectApiName,
    selected,
    // With its length: a fictional number in place of a phone has to fit the
    // field it goes in. With the class the org's classification gives it,
    // which its category falls back on.
    fields: selected.map((name) => {
      const field = byName.get(name);
      const classification = classes?.[objectApiName]?.[name];
      return {
        name: rename[name] ?? name,
        type: field?.type ?? '',
        ...(field?.length !== undefined ? { length: field.length } : {}),
        ...(classification !== undefined ? { classification } : {}),
        ...writtenFieldFacts(field, rename[name] ?? name, write.targetFields),
      };
    }),
    methods,
  };
}

/** The fields of an object that hold the names looked for, by their source names. */
export interface NameFields {
  /** A person's first and last name, both anonymized, their middle name with them. */
  person?: { first: string; last: string; middle?: string };
  /** The name of a company. */
  company?: string;
  /** A person's name whole. */
  whole: readonly string[];
}

/** The one element of a list of one. */
function only(names: readonly string[]): string | undefined {
  return names.length === 1 ? names[0] : undefined;
}

/**
 * Which of an object's anonymized fields hold the names looked for: a first
 * and a last name — the platform's, or a custom pair, where one field says
 * each —, a company's, a name whole. A field the run writes as read holds
 * none: its name in a text is the one its copy holds.
 */
export function nameFieldsOf({
  objectApiName,
  selected,
  fields,
}: Omit<AnonymizedAs, 'methods'>): NameFields {
  const typeOf = (name: string): string => fields[selected.indexOf(name)]?.type || 'string';
  const middle = selected.find((name) => /^middle[_ ]?name(?:__c)?$/i.test(name));
  const whole = selected.filter((name) => namesSomeoneWhole(objectApiName, name));
  const firsts = selected.filter((name) => isFirstNameField(name));
  const lasts = selected.filter(
    (name) =>
      name !== middle &&
      !firsts.includes(name) &&
      !whole.includes(name) &&
      name !== 'Suffix' &&
      isPersonNameField(name),
  );
  const first = selected.includes('FirstName') ? 'FirstName' : only(firsts);
  const last = selected.includes('LastName') ? 'LastName' : only(lasts);
  const companies = selected.filter(
    (name) => everythingKindOf(objectApiName, { name, type: typeOf(name) }) === 'company_name',
  );
  // An account's own name, before the one it trades under.
  const company = companies.find((name) => name === 'Name') ?? companies[0];
  return {
    ...(first && last ? { person: { first, last, ...(middle ? { middle } : {}) } } : {}),
    ...(company ? { company } : {}),
    whole,
  };
}

/** How the names of a run are read in its source: what the run's executor gives. */
export interface NamesRead {
  /** Whether the run copies the object: records looked up in the target alone keep their name. */
  copied: (objectApiName: string) => boolean;
  /** The object's fields in the source. */
  describe: (objectApiName: string) => Promise<readonly FieldInfo[]>;
  /** How the run anonymizes the object, of these fields. */
  as: (objectApiName: string, fields: FieldInfo[]) => AnonymizedAs;
  /**
   * The object's rows the run reads, those columns alone, no more than `most`,
   * a page at a time in the order of their ids, from the one past `afterId`.
   */
  pages: (
    objectApiName: string,
    select: readonly string[],
    most: number,
    afterId?: string,
  ) => AsyncIterable<SourceRow[]>;
  /** The rows of the object a request of those columns gives. */
  perRequest: (objectApiName: string, select: readonly string[]) => number;
  stopped: () => boolean;
}

/**
 * The statement that reads the names of an object, under the filter its rows
 * are read under.
 *
 * @param afterId - The last row a read that failed gave: the read goes on past it.
 */
export function namesStatement(
  objectApiName: string,
  select: readonly string[],
  filter: string | undefined,
  most: number,
  afterId?: string,
): string {
  const conditions = [
    ...(filter ? [`(${filter})`] : []),
    ...(isRecordId(afterId) ? [`Id > '${afterId}'`] : []),
  ];
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
  const from = assertSoqlIdentifier(objectApiName);
  return `SELECT ${select.join(', ')} FROM ${from}${where} ORDER BY Id LIMIT ${most}`;
}

/**
 * How an object's names are read ahead, and the columns that takes: people by
 * two fields, and the accounts, with what else their records name whole — an
 * assistant, a spouse. Undefined for any other object: the name a case was
 * opened under is taken as the case is written, for the texts after it.
 */
async function readAheadOf(
  objectApiName: string,
  { copied, describe, as: asOf }: NamesRead,
): Promise<{ as: AnonymizedAs; select: string[] } | undefined> {
  if (!copied(objectApiName)) return undefined;
  const fields = await describe(objectApiName);
  const as = asOf(objectApiName, [...fields]);
  const { person, company, whole } = nameFieldsOf(as);
  if (!person && !(company && objectApiName === 'Account')) return undefined;
  const columns = [person?.first, person?.middle, person?.last, company, ...whole];
  if (objectApiName === 'Contact') columns.push('IsPersonAccount');
  const shown = new Set(fields.flatMap((field) => (field.queryable === false ? [] : [field.name])));
  return {
    as,
    select: ['Id', ...columns.flatMap((name) => (name && shown.has(name) ? [name] : []))],
  };
}

/** The names of one run: see the module's comment. */
export class NamesOfTheRun {
  private readonly names: RunNames;

  /** The objects whose names could not be read ahead, with why. */
  private readonly unread: Array<{ objectApiName: string; code: string }> = [];

  /** @param anonymize - The run's own: a name in a text is the one it writes on the record. */
  constructor(
    private readonly anonymize: (request: ForgeAnonymizeRequest) => Record<string, unknown>[],
    private readonly most: number = RUN_NAMES_MOST,
  ) {
    this.names = new RunNames(most);
  }

  /**
   * Take the names of an object's rows, as the source holds them, once each.
   */
  take(as: AnonymizedAs, sources: readonly SourceRow[]): void {
    const { person, company, whole } = nameFieldsOf(as);
    if (!person && !company && whole.length === 0) return;
    const { objectApiName, selected, fields, methods } = as;
    const wanted = new Set(
      [person?.first, person?.last, company, ...whole].filter((name) => name !== undefined),
    );
    const asked = selected.flatMap((name, at) => (wanted.has(name) ? [{ name, at }] : []));
    /** What the run writes for a field of a row, under the name it is written by. */
    const writtenOf = (source: SourceRow): ((name: string) => string | null) => {
      const [row] = this.anonymize({
        objectApiName,
        records: [Object.fromEntries(asked.map(({ name, at }) => [fields[at].name, source[name]]))],
        sourceIds: [String(source['Id'] ?? '')],
        fields: asked.map(({ at }) => fields[at]),
        methods,
        // As on its own record: the mode is what reads a name in some fields.
        everything: true,
      });
      return (name) => {
        const value = row?.[fields[selected.indexOf(name)].name];
        return typeof value === 'string' && value !== '' ? value : null;
      };
    };
    for (const source of sources) {
      const id = String(source['Id'] ?? '');
      // The contact the platform makes of a person account: the account is the person.
      if (id === '' || (objectApiName === 'Contact' && source['IsPersonAccount'] === true)) {
        continue;
      }
      if (person) {
        const { first, last, middle } = person;
        const held = {
          id,
          first: source[first],
          last: source[last],
          ...(middle ? { middle: source[middle] } : {}),
        };
        this.names.addPerson(held, () => {
          const written = writtenOf(source);
          return { first: written(first), last: written(last) };
        });
      }
      // A person account's `Name` is the person's, which the org composes.
      if (company && !(objectApiName === 'Account' && source['LastName'])) {
        this.names.addCompany(id, source[company], () => writtenOf(source)(company));
      }
      for (const field of whole) {
        this.names.addWhole(id, source[field], () => writtenOf(source)(field));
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
  of(as: AnonymizedAs, sources: readonly SourceRow[]): (row: number) => NamesAround | undefined {
    this.take(as, sources);
    for (const source of sources) this.names.tie(source);
    return (row) => {
      const source = sources[row];
      return source && !this.names.empty ? this.names.around(source) : undefined;
    };
  }

  /**
   * Take the names of a run that reads everything before it writes, from the
   * rows it holds: no request more.
   */
  takeRead(
    read: ReadonlyMap<string, { fieldInfos: FieldInfo[]; records: readonly SourceRow[] }>,
    { copied, as }: NamesRead,
  ): void {
    for (const [objectApiName, { fieldInfos, records }] of read) {
      if (copied(objectApiName)) this.take(as(objectApiName, fieldInfos), records);
    }
  }

  /**
   * Read the names of a run that writes each object as it reads it, before
   * its first write. A read whose failure may pass is asked again, from the
   * last row it gave, as those of the records are; one the source refuses is
   * kept, for the run to say ({@link report}), and the run goes on without
   * those names.
   *
   * @param nodes - The objects of the run, in the order it writes them.
   */
  async readAhead(nodes: ReadonlyArray<{ objectApiName: string }>, run: NamesRead): Promise<void> {
    for (const { objectApiName } of nodes) {
      try {
        const read = await askedAgain(() => readAheadOf(objectApiName, run), run.stopped);
        if (!read) continue;
        // One past the bound: the run says it met it. A sample's pages go by
        // its ids, which no statement bounds.
        let rows = 0;
        const pages = pagesAskedAgain(
          (afterId) => run.pages(objectApiName, read.select, this.most + 1, afterId),
          run.stopped,
        );
        for await (const page of pages) {
          if (run.stopped()) return;
          this.take(read.as, page);
          if ((rows += page.length) > this.most) break;
        }
      } catch (err: unknown) {
        this.unread.push({ objectApiName, code: codeOf(err) });
      }
    }
  }

  /** What the run's result says of it: nothing when it held no name and missed none. */
  report(): { namesInTexts?: NamesInTexts } {
    return namesInTextsOf(this.names, this.unread);
  }
}

/** The names of a run that anonymizes in the mode `everything`; nothing for any other. */
export function namesOf(
  anonymization: { everything?: boolean } | undefined,
  anonymize: ConstructorParameters<typeof NamesOfTheRun>[0] | null,
): { names?: NamesOfTheRun } {
  return anonymization?.everything && anonymize ? { names: new NamesOfTheRun(anonymize) } : {};
}

/**
 * The requests reading the names ahead takes: of the rows the run reads of
 * each object, no more than the names it keeps. An object whose describe
 * fails counts none: nothing more of it is read.
 *
 * @param rows - The rows the run reads, per object.
 */
export async function namesAheadRequests(
  rows: ReadonlyMap<string, number>,
  run: NamesRead,
): Promise<number> {
  let requests = 0;
  for (const [objectApiName, count] of rows) {
    const read = await readAheadOf(objectApiName, run).catch(() => undefined);
    if (!read) continue;
    const per = Math.max(1, run.perRequest(objectApiName, read.select));
    requests += Math.max(1, Math.ceil(Math.min(count, RUN_NAMES_MOST) / per));
  }
  return requests;
}
