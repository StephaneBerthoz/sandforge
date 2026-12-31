/**
 * What a Forge run anonymized as it wrote its rows, per object: the fields it
 * anonymized, under their source names (`anonymizedAsWritten`), and apart the
 * short texts it read for the personal data they hold in the mode
 * `everything` (`shortTexts`, `ForgeRunAnonymization.shortTextsOf`).
 *
 * A clone read the short texts of a contact and redacted them, and nothing it
 * printed named one: its results, its `--json` and the verification of its
 * values knew the fields it anonymized alone. An object it read short texts of
 * and anonymized no field of came out as an entry of no field, and the
 * verification never read its copies, the names of the run in them among
 * what it missed.
 *
 * The fields asked are the source's. One the target does not show the user
 * the run writes as is in no row, and is named apart (`notInTarget`): noted
 * as anonymized, the verification of a clone into an org without person
 * accounts looked for 27 of them there and could never conclude.
 */

import type { ForgeFieldsAnonymized, HeldInKeys, TextsCut } from '@sandforge/shared';

import { KeysHolding } from '../dataops/keysHolding.js';
import { TextsCutShort } from '../dataops/textsCut.js';
import type { FieldInfo } from './ForgeExecutor.js';
import type { RecordTypeValues } from './stages/RecordTypePicklists.js';
import type { GivenInEmptied } from './stages/requiredPicklists.js';
import type { UpsertOfThePage } from './uniquePersonalFields.js';

/** Add names to an object's set, none when there are none: no entry is empty. */
function addTo(
  kept: Map<string, Set<string>>,
  objectApiName: string,
  names: readonly string[],
): void {
  if (names.length === 0) return;
  const set = kept.get(objectApiName) ?? new Set<string>();
  for (const name of names) set.add(name);
  kept.set(objectApiName, set);
}

/** A map of sets as a result lists it: per object, its names sorted. */
function listed(kept: ReadonlyMap<string, ReadonlySet<string>>): ForgeFieldsAnonymized[] {
  return [...kept].map(([objectApiName, names]) => ({ objectApiName, fields: [...names].sort() }));
}

/** What a page of rows is anonymized for: its upsert, and the fields its target takes. */
export interface AnonymizedWrite {
  /** Upserted, the personal key the page goes by goes as read. */
  upsert?: UpsertOfThePage;
  /** The target's describe of the object: a field it holds unique takes a pseudonym per value. */
  targetFields?: readonly FieldInfo[];
  /**
   * The same describe for a parent from outside the scope, read for what the
   * target shows alone (`notInTarget`) and for what it requires.
   */
  shown?: readonly FieldInfo[];
  /** What the record type of each row allows of the target's picklists, when it was read. */
  recordTypes?: ReadonlyMap<string, RecordTypeValues>;
  /** Filled with what each row is given in the required picklists emptied, for the results to name. */
  given?: GivenInEmptied;
}

/** A row about to be written. */
type Row = Readonly<Record<string, unknown>>;

/** What a run's summary says it anonymized, and what it left as read. */
export interface AnonymizedSaid {
  /**
   * Per object, the fields the run anonymized in the rows it sent — or, on a
   * dry run, would send —, under their source names: a node's selection, or
   * what the detector named on an object no node knows the fields of, which
   * nothing else names. Set by every run that anonymizes.
   */
  anonymizedAsWritten?: ForgeFieldsAnonymized[];
  /**
   * Per object, the short texts the mode `everything` read for the personal
   * data they hold in the rows it sent, under their source names
   * (`ForgeRunAnonymization.shortTextsOf`). Absent when it read none.
   */
  shortTexts?: ForgeFieldsAnonymized[];
  /** In that mode, the keys it wrote as read that hold personal data (`keysHolding.ts`). */
  heldInKeys?: HeldInKeys;
  /** The texts that lost their end, cut to the length their field takes (`textsCut.ts`). */
  textsCut?: TextsCut;
}

/** What a run anonymized as it wrote, kept as its rows are written. */
export class AnonymizedAsWritten {
  private readonly fields = new Map<string, Set<string>>();
  private readonly texts = new Map<string, Set<string>>();
  private readonly missing = new Map<string, Set<string>>();
  /** The keys it leaves as read, and those that hold personal data. */
  readonly keys = new KeysHolding();
  /** The texts it cut to the length their field takes. */
  readonly cut = new TextsCutShort();

  /**
   * Note what one page of an object's rows had anonymized.
   *
   * @param selected - The fields anonymized, by their source names.
   * @param texts - The short texts read, by the names the rows hold them
   *   under: a field `--map` renamed is said under its source name.
   * @param rename - Source to target field names.
   * @param rows - The rows, about to be written: none, and nothing is noted.
   * @param write - What the target shows of the object, which tells a field
   *   no row carries because the target does not have it. Not described,
   *   every field asked is noted as anonymized.
   */
  note(
    objectApiName: string,
    selected: readonly string[],
    texts: ReadonlyArray<{ name: string }>,
    rename: Readonly<Record<string, string>>,
    rows?: readonly Row[],
    write: Pick<AnonymizedWrite, 'targetFields' | 'shown'> = {},
  ): void {
    if (rows?.length === 0) return;
    const describe = write.targetFields ?? write.shown;
    const shown = describe && new Set(describe.map((field) => field.name.toLowerCase()));
    /** Whether no row carries `name`, as written, for want of it in the target. */
    const absent = (name: string): boolean =>
      shown !== undefined &&
      !shown.has(name.toLowerCase()) &&
      rows?.some((row) => name in row) !== true;
    const left = new Set(selected.filter((name) => absent(rename[name] ?? name)));
    addTo(
      this.fields,
      objectApiName,
      selected.filter((name) => !left.has(name)),
    );
    addTo(this.missing, objectApiName, [...left]);
    if (texts.length === 0) return;
    const sourceOf = new Map(Object.entries(rename).map(([source, target]) => [target, source]));
    addTo(
      this.texts,
      objectApiName,
      texts
        .filter((field) => !absent(field.name))
        .map((field) => sourceOf.get(field.name) ?? field.name),
    );
  }

  /**
   * The fields anonymized on an object so far, by their source names: what
   * the run writes itself in its rows (`writtenByTheRun`). None of the short
   * texts, which change only where personal data is found.
   */
  fieldsOf(objectApiName: string): ReadonlySet<string> {
    return this.fields.get(objectApiName) ?? new Set<string>();
  }

  /**
   * What the run's result says of it: `anonymizedAsWritten` always, each
   * object with the fields the target does not show (`notInTarget`),
   * `shortTexts` when it read some, `heldInKeys` when keys it left as read
   * hold personal data, and `textsCut` when texts lost their end.
   */
  report(): AnonymizedSaid & Required<Pick<AnonymizedSaid, 'anonymizedAsWritten'>> {
    const shortTexts = listed(this.texts);
    const objects = new Set([...this.fields.keys(), ...this.missing.keys()]);
    return {
      anonymizedAsWritten: [...objects].map((objectApiName) => {
        const fields = this.fieldsOf(objectApiName);
        const missing = [...(this.missing.get(objectApiName) ?? [])].filter((f) => !fields.has(f));
        return {
          objectApiName,
          fields: [...fields].sort(),
          ...(missing.length > 0 ? { notInTarget: missing.sort() } : {}),
        };
      }),
      ...(shortTexts.length > 0 ? { shortTexts } : {}),
      ...this.keys.report(),
      ...this.cut.report(),
    };
  }
}

/**
 * The line of a clone's results that counts the short texts it read, by
 * object, and says what it took out of them; `--json` names each.
 *
 * @param dryRun - A dry run says what it would read.
 */
export function shortTextsSummaryLines(
  shortTexts: readonly ForgeFieldsAnonymized[] | undefined,
  dryRun: boolean,
): string[] {
  const objects = (shortTexts ?? [])
    .filter(({ fields }) => fields.length > 0)
    .sort(
      (a, b) => b.fields.length - a.fields.length || a.objectApiName.localeCompare(b.objectApiName),
    );
  if (objects.length === 0) return [];
  const count = objects.reduce((sum, { fields }) => sum + fields.length, 0);
  return [
    `${dryRun ? 'short texts it would read' : 'short texts read'}: ${count} of ` +
      `${objects.length} object(s): ` +
      `${objects.map(({ objectApiName, fields }) => `${objectApiName} ${fields.length}`).join(', ')} ` +
      '(an address, an IBAN, a card or a social security number whose check holds, a phone number ' +
      "after its country code, in a country's groups or after a word such as Tel, and the record's " +
      'name, email or phone replaced where they stand, ' +
      'a first or a middle name beside another of its names, alone in the field, or with a capital ' +
      'where it is no common word; any other code or ' +
      'number as read; --json names each under shortTexts)',
  ];
}
