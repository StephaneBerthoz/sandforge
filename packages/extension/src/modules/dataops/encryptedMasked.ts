/**
 * The encrypted fields a masking cannot keep the values of.
 *
 * A user without View Encrypted Data reads a classic encrypted field masked,
 * `XXXXX1234`. The snapshot a masking takes first kept that mask as the
 * field's value, and its restore wrote it over the field: the value was gone,
 * and the restore said it had put it back.
 */

import {
  maskedEncryptedFields,
  viewsEncryptedDataOnce,
  type FieldsDescribe,
  type RowsQuery,
} from '../sync/encryptedFields.js';

/** One object a masking writes, with the fields its rules name. */
export interface MaskedObject {
  objectApiName: string;
  fields: readonly string[];
}

/**
 * Of the fields a masking writes, those the user reads masked, as
 * `Object.Field`, each once, under the name the org gives it.
 *
 * @param readMasked - An object's encrypted fields the user reads masked
 *   (`maskedEncryptedFields`).
 */
async function fieldsReadMasked(
  masked: readonly MaskedObject[],
  readMasked: (objectApiName: string) => Promise<string[]>,
): Promise<string[]> {
  const found = new Set<string>();
  for (const { objectApiName, fields } of masked) {
    const written = new Set(fields.map((field) => field.toLowerCase()));
    for (const field of await readMasked(objectApiName)) {
      if (written.has(field.toLowerCase())) found.add(`${objectApiName}.${field}`);
    }
  }
  return [...found];
}

/**
 * Why a run that keeps the values first writes nothing over such fields, and
 * the two ways on.
 *
 * @param onPage - Whether it was asked on the DataOps page, whose Apply
 *   confirmation holds the box: the command line and a pipeline always keep
 *   the values.
 */
function encryptedNotKeptMessage(fields: readonly string[], onPage: boolean): string {
  return (
    `Nothing was masked: the user SandForge connects as reads ${fields.join(', ')} masked, ` +
    'without the View Encrypted Data permission, so the backup taken first would keep the mask ' +
    'as the value, and a restore would write it over the field. Give that user View Encrypted ' +
    'Data and run it again; or, to mask without a way back, apply the template ' +
    (onPage ? '' : 'from the DataOps panel ') +
    'with “Keep the values first” unticked in its confirmation.'
  );
}

/**
 * Why a run that keeps the values first is refused before it writes: it masks
 * an encrypted field the user reads masked, whose value no snapshot can hold.
 * Undefined when it masks none. The fields go with the refusal: the panel
 * says them in place of the slices it offers other refused snapshots, which
 * this refuses as well.
 *
 * @param query - A read of the org the run masks.
 * @param describe - An object's fields, as the org gives them.
 */
export async function encryptedNotKept(
  query: RowsQuery,
  describe: FieldsDescribe,
  masked: readonly MaskedObject[],
  onPage: boolean,
): Promise<{ fields: string[]; message: string } | undefined> {
  const readMasked = maskedEncryptedFields(viewsEncryptedDataOnce(query), describe);
  const fields = await fieldsReadMasked(masked, readMasked);
  return fields.length > 0
    ? { fields, message: encryptedNotKeptMessage(fields, onPage) }
    : undefined;
}
