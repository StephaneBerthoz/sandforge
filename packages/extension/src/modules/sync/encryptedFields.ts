/**
 * Whether the user a connection runs as reads classic encrypted fields
 * (`encryptedstring`) in clear: the View Encrypted Data permission, read from
 * `UserPermissionAccess`, which answers for the running user.
 *
 * Without it the API answers every such field masked (`***-**-1234`). The
 * values a Sync run wrote over were kept as the target answered them: a mask
 * was kept as the value from before, written back by the run's removal — or
 * compared with the mask the field still answered, counted given back, and
 * not written — and the removal said the value was back.
 */

import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';

/** Reads the target with SOQL: every row a statement returns. */
export type RowsQuery = (soql: string) => Promise<Array<Record<string, unknown>>>;

/** The field type of a classic encrypted field, as a describe names it. */
export const ENCRYPTED_FIELD_TYPE = 'encryptedstring';

/** What the org says of the permission: `unread`, and why, when it would not say. */
export interface EncryptedView {
  views: boolean;
  unread?: string;
}

/**
 * Whether the running user reads encrypted fields in clear, an answer that
 * never came told apart from a permission the user lacks: said as lacking, a
 * read cut short sent its reader to grant what the user already holds. An org
 * that will not say is taken for one that does not: a field read masked and
 * kept as the value from before writes the mask back.
 */
export async function readEncryptedView(query: RowsQuery): Promise<EncryptedView> {
  try {
    const [row] = await query('SELECT PermissionsViewEncryptedData FROM UserPermissionAccess');
    return row
      ? { views: row.PermissionsViewEncryptedData === true }
      : { views: false, unread: 'the org gave no answer' };
  } catch (err: unknown) {
    return { views: false, unread: extractErrorMessage(err) };
  }
}

/**
 * Whether a user reads encrypted fields in clear, as a run asks it: `unread`
 * gives, once it was asked, why the org would not say, when it would not. The
 * fields are left out all the same, and named with that reason.
 */
export interface ViewsEncrypted {
  (): Promise<boolean>;
  unread?(): string | undefined;
}

/**
 * {@link readEncryptedView}, asked once, the first time a call writes an
 * encrypted field, and answered from then on without asking again.
 */
export function viewsEncryptedDataOnce(query: RowsQuery): ViewsEncrypted {
  let asked: Promise<EncryptedView> | undefined;
  let unread: string | undefined;
  const views = async (): Promise<boolean> => {
    asked ??= readEncryptedView(query);
    const view = await asked;
    unread = view.unread;
    return view.views;
  };
  return Object.assign(views, { unread: () => unread });
}

/** Why the org would not say whether the user views encrypted data, for what names the fields left out. */
export function encryptedUnreadOf(views: Pick<ViewsEncrypted, 'unread'> | undefined): {
  encryptedUnread?: string;
} {
  const unread = views?.unread?.();
  return unread === undefined ? {} : { encryptedUnread: unread };
}

/** An object's fields as a describe names and types them. */
export type FieldsDescribe = (
  objectApiName: string,
) => Promise<{ fields: ReadonlyArray<{ name: string; type?: string }> }>;

/** The encrypted fields of an object read masked, with why the org would not say ({@link ViewsEncrypted}). */
export interface MaskedFieldsOf {
  (objectApiName: string): Promise<string[]>;
  unread?(): string | undefined;
}

/**
 * The classic encrypted fields of an object that the user a connection runs
 * as reads masked: none when it views encrypted data in clear, or when the
 * object has none, or would not describe. Each object is described once, and
 * the permission asked (`viewsEncrypted`) only of one that has such a field:
 * most objects of most orgs have none.
 *
 * A Sync run copied what the source answered for them, `***-**-1234`, into
 * the target, over the real value of a record it updated; and the backup of
 * a DataOps operation kept the masks, which a restore wrote back.
 *
 * @param viewsEncrypted - Whether the user reads them in clear (`viewsEncryptedDataOnce`).
 * @param describe - The object's describe.
 */
export function maskedEncryptedFields(
  viewsEncrypted: ViewsEncrypted,
  describe: FieldsDescribe,
): MaskedFieldsOf {
  const byObject = new Map<string, Promise<string[]>>();
  const masked = (objectApiName: string): Promise<string[]> => {
    let fields = byObject.get(objectApiName);
    if (!fields) {
      fields = (async () => {
        let encrypted: string[];
        try {
          const described = await describe(objectApiName);
          encrypted = described.fields
            .filter((field) => field.type === ENCRYPTED_FIELD_TYPE)
            .map((field) => field.name);
        } catch {
          return [];
        }
        return encrypted.length > 0 && !(await viewsEncrypted()) ? encrypted : [];
      })();
      byObject.set(objectApiName, fields);
    }
    return fields;
  };
  return Object.assign(masked, { unread: () => viewsEncrypted.unread?.() });
}

/**
 * Whether `now`, what a user who reads the field masked was answered, may be
 * the mask of `written`: it proves neither that the org holds it nor that it
 * holds another. A mask is answered for a value alone, so a field empty on
 * one side and not on the other holds otherwise, masked or not.
 */
export function mayBeMaskOf(written: unknown, now: unknown): boolean {
  return !isEmpty(written) && !isEmpty(now);
}

/** Whether a field holds no value. */
function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}
