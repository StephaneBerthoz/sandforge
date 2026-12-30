/**
 * The companies a clone in the mode `everything` anonymized, and those of the
 * accounts its records point at and it did not copy, looked for in the
 * texts of the copies as the run looked for them (`RunNames`): in those of
 * the records tied to each alone, by its whole name or without its legal
 * form where the rest says the company and nothing else. What the run leaves
 * on purpose — a word of any text, "an orange box" for Orange SA, a link, the
 * text of a record tied to none — is no name left.
 *
 * What the run wrote for a company it did not copy is on no copy: any name it
 * makes up may be that one ({@link CompaniesOfTheRun.takeOutside}).
 *
 * The names and what each record points at come from the source's rows, held
 * for the time of the verification and never said.
 */

import { MADE_UP_COMPANIES } from '../autopilot/SmartAnonymizer.js';
import { RunNames } from '../dataops/runNames.js';
import { namesCompany, type KnownValue } from '../dataops/textRedaction.js';

type SourceRow = Readonly<Record<string, unknown>>;

/**
 * Whether a text names a company the run wrote no name of on a record, one of
 * those it makes up in its place aside: "Evergreen Co" for "Evergreen Inc".
 */
export function namesCompanyAsIs(text: string, company: KnownValue): boolean {
  const rest = MADE_UP_COMPANIES.reduce(
    (kept, name) => (name === company.original.trim() ? kept : kept.split(name).join(' ')),
    text,
  );
  return namesCompany(rest, company, true);
}

/** The companies of a run: see the module's comment. */
export class CompaniesOfTheRun {
  private readonly names = new RunNames();

  /** The companies each record of the batch read is tied to, by its copy. */
  private tied = new Map<string, readonly KnownValue[]>();

  /** The company each record of the batch read is, by its copy. */
  private own = new Map<string, KnownValue>();

  /** Those of the accounts the run did not copy. */
  private readonly outside = new Set<KnownValue>();

  /** @param keyOf - A record by its id, of either length. */
  constructor(private readonly keyOf: (id: string) => string) {}

  /** Take the companies the rows of an object are, by the field that holds their name. */
  take(objectApiName: string, rows: Iterable<SourceRow>, field: string): void {
    for (const row of rows) {
      // A person account's `Name` is the person's, which the org composes.
      if (typeof row.Id !== 'string' || (objectApiName === 'Account' && row.LastName)) continue;
      this.names.addCompany(row.Id, row[field], () => null);
    }
  }

  /** Take the companies of accounts the run did not copy, no person account among them. */
  takeOutside(accounts: Iterable<SourceRow>): void {
    for (const { Id, Name } of accounts) {
      if (typeof Id !== 'string') continue;
      this.names.addCompany(Id, Name, () => null);
      for (const company of this.names.around({ Id }).companies) this.outside.add(company);
    }
  }

  /** Take the records the run did not copy that its own lead to a company through: an email's case. */
  tieOutside(records: Iterable<SourceRow>): void {
    for (const record of records) this.names.tie(record);
  }

  /** Note what the rows of a batch point at, each with its copy, for {@link leftIn}. */
  tie(pairs: ReadonlyArray<{ target: string; row: SourceRow }>): void {
    for (const { row } of pairs) this.names.tie(row);
    this.tied = new Map(
      pairs.map(({ target, row }) => [this.keyOf(target), this.names.around(row).companies]),
    );
    this.own = new Map(
      pairs.flatMap(({ target, row }) => {
        const [own] = this.names.around({ Id: row.Id }).companies;
        return own ? [[this.keyOf(target), own] as const] : [];
      }),
    );
  }

  /**
   * Note the name the copy of a company holds: made up, it is no name left. A
   * source anonymized before holds names drawn from the same, "Summit Inc"
   * become "Summit Group".
   */
  written(target: string, name: unknown): void {
    const own = this.own.get(this.keyOf(target));
    if (own && typeof name === 'string' && name !== own.original) own.masked = name;
  }

  /**
   * Whether a text of a copy names a company its record is tied to.
   *
   * @param held - What the source holds in that text, when known. A name it
   *   did not hold there may be the made-up one of a company whose copy is
   *   not read yet: the answer is then a question to ask once every copy is.
   */
  leftIn(target: string, text: string, held: string | undefined): boolean | (() => boolean) {
    const companies = this.tied.get(this.keyOf(target)) ?? [];
    const left = (): KnownValue[] => {
      const rest = companies.reduce(
        (kept, { masked }) => (masked ? kept.split(masked).join(' ') : kept),
        text,
      );
      // One of those the run makes up may be there for a company it did not copy.
      const someOutside = companies.some((company) => this.outside.has(company));
      return companies.filter((company) =>
        someOutside ? namesCompanyAsIs(rest, company) : namesCompany(rest, company, true),
      );
    };
    const named = left();
    if (named.length === 0) return false;
    if (held === undefined || named.some((company) => namesCompany(held, company, true)))
      return true;
    return companies.every(({ masked }) => masked) || (() => left().length > 0);
  }
}
