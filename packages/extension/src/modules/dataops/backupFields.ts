/**
 * The fields of an object a backup reads, and the ones it leaves out because
 * what the org answers for them is not their value: an encrypted field the
 * user reads masked, and a file's content, answered as the address to
 * download it from. Kept, either was the value from before, and a restore
 * wrote the mask, or the address, over what the org holds.
 */

import { closedToUser, type FieldAccess } from '../../core/metadata/CrudFlsGuard.js';
import {
  ENCRYPTED_FIELD_TYPE,
  encryptedUnreadOf,
  type ViewsEncrypted,
} from '../sync/encryptedFields.js';

/** A field as its object's describe names and types it. */
export interface DescribedField {
  name: string;
  type?: string;
}

/** The describe type of a field holding a file's content, such as an attachment's `Body`. */
const FILE_CONTENT_TYPE = 'base64';

/** The fields that hold a file's content, which a query answers as an address. */
export function fileContentFields(fields: readonly DescribedField[]): string[] {
  return fields.filter((field) => field.type === FILE_CONTENT_TYPE).map((field) => field.name);
}

/** What a backup of every field reads of an object. */
export interface FieldsToBackUp {
  /**
   * The fields read, ready for a SELECT. Named one by one: `FIELDS(ALL)` is
   * refused past `LIMIT 200`, and a backup reads every page of the object.
   */
  select: string;
  /** The fields left out, each named: see `BackupObjectNotes`. */
  notKept: string[];
  /** Of those, the ones that hold a file's content. */
  fileContents: string[];
  /** Why the org would not say whether the user reads the encrypted ones in clear. */
  encryptedUnread?: string;
  /** Of the fields read, those a restore sends nothing back of: see `BackupObjectNotes`. */
  notWritable?: string[];
}

/**
 * @param viewsEncrypted - Whether the user reads encrypted fields in clear,
 *   asked only of an object that has one; without it they are read as any other.
 */
export async function fieldsToBackUp(
  fields: ReadonlyArray<DescribedField & FieldAccess>,
  viewsEncrypted?: ViewsEncrypted,
): Promise<FieldsToBackUp> {
  const fileContents = fileContentFields(fields);
  const encrypted = fields.filter((f) => f.type === ENCRYPTED_FIELD_TYPE).map((f) => f.name);
  const masked =
    encrypted.length > 0 && viewsEncrypted && !(await viewsEncrypted()) ? encrypted : [];
  const left = new Set([...masked, ...fileContents]);
  const names = fields.map((field) => field.name);
  const notWritable = fields.filter((f) => closedToUser(f) && !left.has(f.name)).map((f) => f.name);
  return {
    select: names.filter((name) => !left.has(name)).join(', '),
    notKept: names.filter((name) => left.has(name)),
    fileContents,
    ...(masked.length > 0 ? encryptedUnreadOf(viewsEncrypted) : {}),
    ...(notWritable.length > 0 ? { notWritable } : {}),
  };
}
