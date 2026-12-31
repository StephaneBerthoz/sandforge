/**
 * The people and the companies the texts of a frozen dataset are read for:
 * those whose records it holds, and those its records point at and it does not
 * hold — the contact of a case extracted without the contacts, the user who
 * handled it, the account of an opportunity.
 *
 * A text under `redact` was read for the values of its own record alone: a
 * case's description went into the dataset, which goes into a repository, with
 * the full name of the contact it was about. The names of the people pointed
 * at are read in the source once the dataset's records are, by their ids
 * (`PeoplePointedAt`), for the objects with such a text; each is looked for as
 * a run looks for a name (`RunNames`), and written as their own record would
 * have it: as the rules write it, made up for someone the dataset does not
 * hold. The links of the text are read for them too (`redactText`).
 *
 * A company is looked for in the texts of the records tied to it alone, as
 * every run looks for it: an opportunity named after its account went into the
 * dataset with the account's real name beside the made-up one of its record.
 * The account of an email is the one of its case, read in the source too where
 * the dataset was extracted without the cases.
 *
 * The names stay with the raw extraction, in memory: none is written, logged
 * or told. Those the source did not give are counted, for the dataset to say,
 * and so is an object whose people are more than are kept
 * ({@link RUN_NAMES_MOST}): one account may have a million contacts.
 */

import { aloneKeyOf, lastKeyOf, lastKeysOfWhole, PeopleOfTheRun } from '../forge/peopleOfTheRun.js';
import { nameKeyOf } from '../dataops/runFullNames.js';
import { saysACompany } from '../dataops/companyShortNames.js';
import { everythingKindOf, READ_ALONE } from '../dataops/everyPersonalField.js';
import { PEOPLE_OBJECTS, PeoplePointedAt, type PeopleRead } from '../dataops/peoplePointedAt.js';
import { isOtherFirstNameField } from '../dataops/firstNameFields.js';
import { halfNamesIn, isLeft } from '../dataops/halfNames.js';
import { withOwnNames } from '../dataops/ownNames.js';
import {
  idKey,
  mayBeAnId,
  RUN_NAMES_MOST,
  RunNames,
  type NamesOfARun,
} from '../dataops/runNames.js';
import { atOnce, type RecordByRecord } from '../../core/common/recordByRecord.js';
import { linksAndAddressesOf, namesCompany, type KnownValue } from '../dataops/textRedaction.js';
import { fieldNamesOf } from '../dataops/fieldNamesOf.js';
import { halvesOfEach, type HalvesOfRow } from '../dataops/personNameParts.js';
import { fieldsOfAPerson, type FieldsOfAPerson } from '../dataops/personRecords.js';
import { halvesOf, type DeterministicPseudonymizer } from './DeterministicPseudonymizer.js';
import { resolveGenerator, type PseudonymRulesFile } from './rulesFile.js';
import type { ExtractedDataset, PeopleOfADataset } from './types.js';

type Row = Readonly<Record<string, unknown>>;

/** What the people are read from: the source, and whether the extraction was stopped. */
export type PeopleSource = Pick<PeopleRead, 'describe' | 'query' | 'stopped'>;

/**
 * Read, in the source, the people and the companies the records of a dataset
 * point at, where a record holds a text the rules redact: nothing is asked
 * otherwise. The account of the case of a comment is asked for too, with whom
 * that case points at, a text being read for those of the record it is on. There are no more
 * companies to read than lookups at one in the dataset, which it holds.
 *
 * @param most - The most people it reads.
 */
export async function peopleOfADataset(
  { objects }: Pick<ExtractedDataset, 'objects'>,
  rules: PseudonymRulesFile,
  source: PeopleSource,
  most: number = RUN_NAMES_MOST,
): Promise<PeopleOfADataset> {
  const named: Array<{ objectApiName: string; rows: readonly Row[] }> = [];
  const between: Row[] = [];
  const notRead = new Map<string, number>();
  const past = new Set<string>();
  let room = most;
  const people = new PeoplePointedAt(
    {
      ...source,
      users: true,
      take: ({ objectApiName }, rows) => {
        room -= rows.length;
        named.push({ objectApiName, rows });
      },
      companies: {
        take: (rows) => named.push({ objectApiName: 'Account', rows }),
        room: () => Infinity,
        leftOut: () => undefined,
        tie: (rows) => rows.forEach((row) => between.push(row)),
      },
      room: () => room,
      leftOut: (objectApiName) => past.add(objectApiName),
      refused: (objectApiName, _err, count) =>
        notRead.set(objectApiName, (notRead.get(objectApiName) ?? 0) + count),
    },
    Infinity,
  );
  for (const { objectApiName, records } of objects) {
    people.hold(
      objectApiName,
      records.map(({ fields }) => fields),
    );
  }
  const withATextOf = new Map(
    objects.map(({ objectApiName, records }) => [
      objectApiName,
      records.flatMap(({ fields }) =>
        holdsARedactedText(objectApiName, fields, rules) ? [fields] : [],
      ),
    ]),
  );
  const withAText = [...withATextOf].filter(([, rows]) => rows.length > 0);
  if (withAText.length > 0) {
    // Of an object with none too: an email is read for the account of its case.
    for (const { objectApiName, records } of objects) {
      people.pass(
        await source.describe(objectApiName),
        records.map(({ fields }) => fields),
      );
    }
  }
  /** The records a text's record points at. */
  const pointedAt = new Set<string>();
  for (const [objectApiName, rows] of withAText) {
    for (const row of rows) {
      for (const value of Object.values(row)) if (mayBeAnId(value)) pointedAt.add(idKey(value));
    }
    await people.readFor(objectApiName, await source.describe(objectApiName), rows);
  }
  for (const { objectApiName, records } of objects) {
    const rows = records.flatMap(({ sourceId, fields }) =>
      pointedAt.has(idKey(sourceId)) ? [fields] : [],
    );
    if (rows.length > 0) {
      await people.readNamedBy(objectApiName, await source.describe(objectApiName), rows);
    }
  }
  return {
    named,
    ...(between.length > 0 ? { between } : {}),
    notRead: [
      ...[...notRead].map(([object, count]) => ({
        object,
        // A relation refused leads to no one knows how many.
        ...(count > 0 ? { people: count } : {}),
      })),
      ...[...past].map((object) => ({ object, past: most })),
    ],
  };
}

/** Whether a record holds words in a field the rules redact. */
function holdsARedactedText(
  objectApiName: string,
  fields: Row,
  rules: PseudonymRulesFile,
): boolean {
  return Object.entries(fields).some(
    ([field, value]) =>
      typeof value === 'string' &&
      value.trim() !== '' &&
      resolveGenerator(rules, objectApiName, field) === 'redact',
  );
}

/** The words of a full name, whatever its case, its accents and the order of its two names. */
const asOneName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== '')
    .sort()
    .join(' ');

/** Which fields are named for a company's name, by object, each read once: every row of an object asks for the same. */
class CompanyNameFields {
  private readonly read = new Map<string, boolean>();

  has(objectApiName: string, name: string): boolean {
    const key = `${objectApiName}.${name}`;
    let is = this.read.get(key);
    if (is === undefined) {
      const kind = everythingKindOf(objectApiName, { name, type: 'string' }, READ_ALONE);
      this.read.set(key, (is = kind === 'company_name'));
    }
    return is;
  }
}

/** The field of a record that holds the name of a company, an account's own before the others; undefined for none. */
function companyFieldOf(
  objectApiName: string,
  row: Row,
  rules: PseudonymRulesFile,
  named: CompanyNameFields,
): string | undefined {
  // A person account's `Name` is the person's, which the org composes.
  const isSomeone = row['IsPersonAccount'] === true || Boolean(row['LastName']);
  if (objectApiName === 'Account') return isSomeone ? undefined : 'Name';
  const fields = Object.keys(row);
  return (
    fields.find((name) => named.has(objectApiName, name)) ??
    fields.find((name) => resolveGenerator(rules, objectApiName, name) === 'companyName')
  );
}

/** What a dataset writes for the two names of someone; null where it writes nothing. */
interface MadeUp {
  first: string | null;
  last: string | null;
}

const asText = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The keys a value is found by in a text: whole, and by any word of it alone (`PeopleOfTheRun`). */
const keysOf = (value: string | null): string[] =>
  [
    nameKeyOf(value),
    ...lastKeysOfWhole(value),
    ...[value, ...(value?.split(/[\s-]+/) ?? [])].flatMap((each) => [
      aloneKeyOf(each),
      lastKeyOf(each),
    ]),
  ].filter((key) => key !== undefined);

/** What a dataset names someone by. */
type NamedInADataset = Pick<ExtractedDataset, 'objects' | 'people'>;

/** Whom a control looks for in the texts, and what the dataset writes for each name. */
interface PeopleLookedFor {
  held: PeopleOfTheRun;
  writtenFor: ReadonlyMap<string, Set<string>>;
}

/** The names of the people and of the companies of a dataset, as its texts are read for them. */
export class DatasetNames {
  /** Everyone read: how many is bounded as they are ({@link peopleOfADataset}). */
  private readonly names = new RunNames(Infinity);

  /** The full names it writes: one of them left in a text is no one's of the source. */
  private readonly drawn = new Set<string>();

  private readonly companyNames = new CompanyNameFields();

  /** The records of the dataset, and those they are on that it does not hold: whom each points at. */
  private readonly tied: readonly Row[];

  /** Everyone taken, each name as read and what the dataset writes for it. */
  private readonly taken: Array<{
    id: string;
    first: unknown;
    last: unknown;
    written: () => MadeUp;
  }> = [];

  constructor(
    dataset: NamedInADataset,
    private readonly rules: PseudonymRulesFile,
    private readonly pseudonymizer: DeterministicPseudonymizer,
  ) {
    atOnce(this.taking(dataset));
  }

  /** The same, taken one record after the other: see `recordByRecord.ts`. */
  static *read(
    dataset: NamedInADataset,
    rules: PseudonymRulesFile,
    pseudonymizer: DeterministicPseudonymizer,
  ): RecordByRecord<DatasetNames> {
    const names = new DatasetNames({ objects: [] }, rules, pseudonymizer);
    yield* names.taking(dataset);
    return names;
  }

  private *taking({ objects, people }: NamedInADataset): RecordByRecord<void> {
    for (const { objectApiName, records } of objects) {
      const halvesOfRow = halvesOfEach(
        objectApiName,
        records.map(({ fields }) => fields),
      );
      const own = this.pairOf(
        objectApiName,
        records.map(({ fields }) => fields),
      );
      for (const { fields } of records) {
        if (PEOPLE_OBJECTS.includes(objectApiName)) this.take(objectApiName, fields, true);
        else if (own && !this.isWhole(objectApiName, fields)) {
          this.takePair(objectApiName, fields, own);
        } else this.takeWhole(objectApiName, fields, halvesOfRow);
        this.takeCompany(objectApiName, fields, true);
        yield undefined;
      }
    }
    for (const { objectApiName, rows } of people?.named ?? []) {
      for (const row of rows) {
        this.take(objectApiName, row, false);
        this.takeCompany(objectApiName, row, false);
        yield undefined;
      }
    }
    // The account and the contact of a case, for the texts of its comments.
    this.tied = [
      ...objects.flatMap(({ records }) => records.map(({ fields }) => fields)),
      ...(people?.between ?? []),
    ];
    for (const row of this.tied) this.names.tie(row);
  }

  /** @param held - Whether the dataset holds the record that names it. */
  private takeCompany(objectApiName: string, row: Row, held: boolean): void {
    const { Id: id } = row;
    const field = companyFieldOf(objectApiName, row, this.rules, this.companyNames);
    if (typeof id !== 'string' || field === undefined) return;
    this.names.addCompany(id, row[field], () => {
      const generator = resolveGenerator(this.rules, objectApiName, field);
      // The name of a company is no text of its own: one under `redact` is what redact replaces.
      const made = held ? generator !== 'redact' : generator === 'keep';
      const written = this.pseudonymizer.pseudonymize(made ? generator : 'companyName', row[field]);
      return typeof written === 'string' && written !== '' ? written : null;
    });
  }

  /** @param held - Whether the dataset holds their record. */
  private take(objectApiName: string, row: Row, held: boolean): void {
    const { Id: id, LastName: last, MiddleName: middle } = row;
    if (typeof id !== 'string') return;
    for (const field of ['FirstName', ...Object.keys(row).filter(isOtherFirstNameField)]) {
      const first = row[field];
      const other = field !== 'FirstName';
      const written = (): MadeUp => ({
        first: this.written(objectApiName, field, first, held),
        last: this.written(objectApiName, 'LastName', last, held),
      });
      this.taken.push({ id, first, last, written });
      this.names.addPerson({ id, first, last, middle, ...(other ? { other } : {}) }, () => {
        const made = written();
        this.drawn.add(asOneName(`${made.first ?? ''} ${made.last ?? ''}`));
        return made;
      });
    }
  }

  /** The two fields that name whoever the records of an admin's object are, where the rules write a name over the last one. */
  private pairOf(objectApiName: string, rows: readonly Row[]): FieldsOfAPerson | undefined {
    const own = fieldsOfAPerson(
      objectApiName,
      fieldNamesOf(rows).map((name) => ({ name })),
    );
    const isPair = own?.first !== undefined && own.last !== undefined;
    return isPair && resolveGenerator(this.rules, objectApiName, own.last!) !== 'keep'
      ? own
      : undefined;
  }

  /** Whoever a record of an admin's object is, by the fields of their two names, as the rules write each. */
  private takePair(objectApiName: string, row: Row, own: FieldsOfAPerson): void {
    const { first = '', last = '', others } = own;
    const { Id: id } = row;
    if (typeof id !== 'string') return;
    for (const field of [first, ...others]) {
      const written = (): MadeUp => ({
        first: this.written(objectApiName, field, row[field], true),
        last: this.written(objectApiName, last, row[last], true),
      });
      const person = { id, first: row[field], last: row[last] };
      this.taken.push({ ...person, written });
      this.names.addPerson({ ...person, ...(field === first ? {} : { other: true }) }, () => {
        const made = written();
        this.drawn.add(asOneName(`${made.first ?? ''} ${made.last ?? ''}`));
        return made;
      });
    }
  }

  /** Whether the rules write a name whole over the `Name` of a record. */
  private isWhole(objectApiName: string, row: Row): boolean {
    return (
      typeof row['Name'] === 'string' &&
      resolveGenerator(this.rules, objectApiName, 'Name') === 'fullName'
    );
  }

  /** Whoever a record of an admin's object is, by its `Name`, under a rule that writes a name whole. */
  private takeWhole(objectApiName: string, row: Row, halvesOfRow: HalvesOfRow): void {
    const { Id: id, Name: name } = row;
    if (typeof id !== 'string' || typeof name !== 'string') return;
    if (!this.isWhole(objectApiName, row)) return;
    const { first, last } = halvesOf(name, halvesOfRow(row));
    // One word alone names no one in the text of another record.
    if (first === last) return;
    const made = (generator: 'firstName' | 'lastName', half: string): string =>
      String(this.pseudonymizer.pseudonymize(generator, half));
    const written = (): MadeUp => ({
      first: made('firstName', first),
      last: made('lastName', last),
    });
    this.taken.push({ id, first, last, written });
    this.names.addPerson({ id, first, last }, () => {
      const now = written();
      this.drawn.add(asOneName(`${now.first ?? ''} ${now.last ?? ''}`));
      return now;
    });
  }

  /**
   * What a name becomes: what the rules write in the field of the person's own
   * record; for someone the dataset does not hold, whose field the rules may
   * say nothing of, a name made up, unless they keep it.
   */
  private written(
    objectApiName: string,
    field: string,
    name: unknown,
    held: boolean,
  ): string | null {
    const generator = resolveGenerator(this.rules, objectApiName, field);
    const made = field === 'LastName' ? 'lastName' : 'firstName';
    const written = this.pseudonymizer.pseudonymize(
      held || generator === 'keep' ? generator : made,
      name,
    );
    return typeof written === 'string' && written !== '' ? written : null;
  }

  /** What the texts of a record are read for, itself among them. */
  around(fields: Row): NamesOfARun | undefined {
    return this.names.empty ? undefined : this.names.around(fields);
  }

  /**
   * Whether a redacted text still names a company its record is tied to, where
   * its source did: by a name that says the company and no other thing. "Global",
   * "Express" or a name of three letters is a word of any text, and what was
   * written for another company of the text is no name left.
   */
  isACompanyLeftIn(fields: Row, source: string, redacted: string): boolean {
    if (this.names.empty) return false;
    const { companies } = this.names.around(fields);
    const rest = companies.reduce(
      (text, { masked }) => (masked ? text.split(masked).join(' ') : text),
      redacted,
    );
    return companies.some(
      (company) =>
        saysACompany(company.original) &&
        namesCompany(source, company, true) &&
        namesCompany(rest, company, true),
    );
  }

  /**
   * Everyone read, looked for in a text as the verification of a run looks
   * for them, and what the dataset writes for each, by the keys they are found
   * by: worked out for the first text a control reads.
   */
  private get people(): PeopleLookedFor {
    return this.looked ?? atOnce(this.lookingForThem());
  }

  /** Work them out one person after the other, before the first text is read. */
  *lookingForThem(): RecordByRecord<PeopleLookedFor> {
    // An address is looked for as such: the formats of the dataset say it.
    const held = new PeopleOfTheRun(true, Infinity, { apart: linksAndAddressesOf });
    const writtenFor = new Map<string, Set<string>>();
    for (const { id, first, last, written } of this.taken) {
      held.addPerson(id, first, last);
      const { first: madeFirst, last: madeLast } = written();
      const made = [
        ...keysOf(madeFirst),
        ...keysOf(madeLast),
        ...keysOf(`${madeFirst ?? ''} ${madeLast ?? ''}`.trim()),
      ];
      for (const key of [...keysOf(asText(first)), ...keysOf(asText(last))]) {
        const others = writtenFor.get(key) ?? new Set();
        for (const each of made) others.add(each);
        writtenFor.set(key, others);
      }
      yield undefined;
    }
    held.tie(this.tied);
    return (this.looked = { held, writtenFor });
  }

  private looked?: PeopleLookedFor;

  /**
   * Whether a redacted text still says a name its source said, and it was to
   * replace: a full one, the last one after a title, "Mme Waters", the one a
   * login is made of, or the first or the last one alone of whom the record is
   * about, in any form a text writes them in and whatever its tags cut
   * (`PeopleOfTheRun.foundIn`). One the redaction never looks for,
   * "Customer Service", is none, or it would refuse the dataset for good; nor
   * is a made-up one, someone else's in the source.
   *
   * @param known - The record's values, each with what the dataset holds in its place.
   * @param length - The most characters its field takes, which may have cut a name.
   */
  isLeftIn(
    fields: Row,
    source: string,
    redacted: string,
    known: readonly KnownValue[] = [],
    length?: number,
  ): boolean {
    if (this.names.empty) return false;
    const { held, writtenFor } = this.people;
    if (held.cutShortIn(redacted, fields, length, source) === 'name') return true;
    const said = [...held.foundIn(source, fields)].filter((key) => held.isLookedFor(key));
    if (said.length === 0) return false;
    const still = held.foundIn(redacted, fields);
    const left = said.filter((key) => still.has(key));
    if (left.length === 0) return false;
    // What the dataset writes for those the source names, and for the record itself.
    const written = new Set(known.flatMap(({ masked }) => keysOf(masked)));
    for (const key of said.flatMap((each) => [each, ...keysOf(each)])) {
      for (const made of writtenFor.get(key) ?? []) written.add(made);
    }
    return left.some((key) => !written.has(key));
  }

  /** Whether a full name is one the dataset writes for someone it was read for. */
  wrote(name: string): boolean {
    return this.drawn.has(asOneName(name));
  }
}

/**
 * Whether a redacted text says half of a full name its source said, of the
 * record's own people or of another, "Bonjour Isaure Perrin" where it said
 * "Bonjour Isaure Quillfeather" (`halfNames.ts`).
 *
 * @param known - The record's values, each with what the dataset holds in its place.
 * @param names - The people its texts were read for, when the caller has them.
 */
export function holdsHalfAName(
  { fields, source, redacted }: { fields: Row; source: string; redacted: string },
  known: readonly KnownValue[],
  names: DatasetNames | undefined,
): boolean {
  const around = withOwnNames(known, names?.around(fields));
  if (!around || source === redacted) return false;
  return halfNamesIn(source, redacted, {
    namesIn: (lines, apart) => around.foundIn(lines, apart),
    written: [...known, ...around.companies].map(({ masked }) => masked),
    everyForm: true,
    around,
  }).some((half) => isLeft(half, (name) => names?.wrote(name) === true));
}
