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
  readEncryptedView,
  type EncryptedView,
  type FieldsDescribe,
  type RowsQuery,
} from '../sync/encryptedFields.js';

/** Why a masking is refused over the encrypted fields its rules name. */
export interface EncryptedNotKept {
  /** `Object.Field`, each once. */
  fields: string[];
  message: string;
  /** Why the org would not say whether the user reads them in clear, when it would not. */
  unread?: string;
}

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
 * @param unread - Why the org would not say whether the user reads them in clear.
 */
function encryptedNotKeptMessage(
  fields: readonly string[],
  onPage: boolean,
  unread: string | undefined,
): string {
  if (unread !== undefined) {
    return (
      'Nothing was masked: SandForge could not read whether the user it connects as sees ' +
      `${fields.join(', ')} in clear (${unread}), and the backup taken first might keep a mask ` +
      'as the value, which a restore would write over the field. Run it again once the org ' +
      'answers; or, to mask without a way back, apply the template ' +
      (onPage ? '' : 'from the DataOps panel ') +
      'with “Keep the values first” unticked in its confirmation.'
    );
  }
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
): Promise<EncryptedNotKept | undefined> {
  // Asked once, and only of a run that writes an object holding such a field.
  let view: Promise<EncryptedView> | undefined;
  const asked = (): Promise<EncryptedView> => (view ??= readEncryptedView(query));
  const readMasked = maskedEncryptedFields(async () => (await asked()).views, describe);
  const fields = await fieldsReadMasked(masked, readMasked);
  if (fields.length === 0) return undefined;
  const { unread } = await asked();
  return {
    fields,
    message: encryptedNotKeptMessage(fields, onPage, unread),
    ...(unread !== undefined ? { unread } : {}),
  };
}
