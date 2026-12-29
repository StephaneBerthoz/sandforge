/**
 * The encrypted fields an Autopilot run leaves out of its records.
 *
 * A user without View Encrypted Data reads a classic encrypted field masked,
 * `***-**-1234`. The run wrote that mask as the field's value, and said
 * nothing. It goes without the field instead, as a clone and a Sync do, and
 * names it. A field the framework anonymizes is still written: the run makes
 * its value up.
 */

import type { ForgeFieldsLeftOut } from '@sandforge/shared';
import type { SoqlQuery } from '../../core/common/platformRecords.js';
import {
  encryptedUnreadOf,
  maskedEncryptedFields,
  viewsEncryptedDataOnce,
  type MaskedFieldsOf,
} from '../sync/encryptedFields.js';

/** What tells the fields of a run its user reads masked. */
export interface FieldsReadMaskedOf {
  /** The source's describes of the plan's objects, as its scan read them. */
  describes: ReadonlyMap<
    string,
    { fields: ReadonlyArray<{ readonly name: string; readonly type?: string }> }
  >;
  /** The fields the framework anonymizes. */
  rules: ReadonlyArray<{ readonly objectApiName: string; readonly fieldApiName: string }>;
  /** Reads the source: asked once whether its user views encrypted data, of a run that reads such a field. */
  query: SoqlQuery;
}

export class FieldsReadMasked {
  private readonly masked: MaskedFieldsOf;
  private readonly ruled: ReadonlySet<string>;
  private readonly left = new Map<string, Set<string>>();

  constructor({ describes, rules, query }: FieldsReadMaskedOf) {
    this.masked = maskedEncryptedFields(
      viewsEncryptedDataOnce(async (soql) => [...(await query(soql))]),
      async (objectApiName) => describes.get(objectApiName) ?? { fields: [] },
    );
    this.ruled = new Set(rules.map((rule) => `${rule.objectApiName}.${rule.fieldApiName}`));
  }

  /**
   * Take the masks out of a page of records, in place, before anything of
   * them is read for a name or anonymized.
   *
   * @param taken - The fields the target takes, null when nothing says: one
   *   it does not take is not named, as no record went without it.
   */
  async takeOutOf(
    objectApiName: string,
    rows: ReadonlyArray<Record<string, unknown>>,
    taken: () => Promise<ReadonlySet<string> | null>,
  ): Promise<void> {
    if (rows.length === 0) return;
    const masked = (await this.masked(objectApiName)).filter(
      (field) => !this.ruled.has(`${objectApiName}.${field}`),
    );
    if (masked.length === 0) return;
    const written = await taken();
    const named = this.left.get(objectApiName) ?? new Set<string>();
    for (const field of masked) {
      const held = rows.some((row) => row[field] !== null && row[field] !== undefined);
      if (held && written?.has(field) !== false) named.add(field);
      for (const row of rows) delete row[field];
    }
    if (named.size > 0) this.left.set(objectApiName, named);
  }

  /** What the run's result says of it: the fields by object, with why the org would not say when it would not. */
  report(): { encryptedFieldsLeftOut?: ForgeFieldsLeftOut[] } {
    if (this.left.size === 0) return {};
    return {
      encryptedFieldsLeftOut: [...this.left].map(([objectApiName, fields]) => ({
        objectApiName,
        fields: [...fields].sort(),
        ...encryptedUnreadOf(this.masked),
      })),
    };
  }
}
