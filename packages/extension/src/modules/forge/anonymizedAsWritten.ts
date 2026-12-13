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
 */

import type { ForgeFieldsAnonymized } from '@sandforge/shared';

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

/** What a run anonymized as it wrote, kept as its rows are written. */
export class AnonymizedAsWritten {
  private readonly fields = new Map<string, Set<string>>();
  private readonly texts = new Map<string, Set<string>>();

  /**
   * Note what one page of an object's rows had anonymized.
   *
   * @param selected - The fields anonymized, by their source names.
   * @param texts - The short texts read, by the names the rows hold them
   *   under: a field `--map` renamed is said under its source name.
   * @param rename - Source to target field names.
   */
  note(
    objectApiName: string,
    selected: readonly string[],
    texts: ReadonlyArray<{ name: string }>,
    rename: Readonly<Record<string, string>>,
  ): void {
    addTo(this.fields, objectApiName, selected);
    if (texts.length === 0) return;
    const sourceOf = new Map(Object.entries(rename).map(([source, target]) => [target, source]));
    addTo(
      this.texts,
      objectApiName,
      texts.map((field) => sourceOf.get(field.name) ?? field.name),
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
   * What the run's result says of it: `anonymizedAsWritten` always, and
   * `shortTexts` when it read some.
   */
  report(): { anonymizedAsWritten: ForgeFieldsAnonymized[]; shortTexts?: ForgeFieldsAnonymized[] } {
    const shortTexts = listed(this.texts);
    return {
      anonymizedAsWritten: listed(this.fields),
      ...(shortTexts.length > 0 ? { shortTexts } : {}),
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
      '(an address, an IBAN, a card or a social security number whose check holds, a number ' +
      "after its country code and the record's name, email or phone replaced where they stand, " +
      'its first name only beside its last name or alone in the field; any other code or ' +
      'number, and a name the record does not hold, as read; --json names ' +
      'each under shortTexts)',
  ];
}
