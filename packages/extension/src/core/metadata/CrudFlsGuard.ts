import type { ObjectDescribe, FieldDescribe } from './describeTypes.js';

/** DML operation type that requires CRUD permission verification. */
export type CrudOperation = 'insert' | 'update' | 'upsert' | 'delete';

/**
 * The code a refusal of the guard's is said under, in front of its English:
 * the panels word it in the interface language by that code (the error
 * catalogue's `CRUD_FLS_DENIED`), where they showed the sentence as it came.
 */
export const CRUD_FLS_DENIED = 'CRUD_FLS_DENIED';

/**
 * The refusal of fields the user may not write, as the guard and the restore
 * that partitions a backup's fields word it.
 */
export function flsViolation(
  objectApiName: string,
  deniedFields: readonly string[],
  operation: CrudOperation,
): string {
  return (
    `${CRUD_FLS_DENIED}: FLS violation on '${objectApiName}': fields [${deniedFields.join(', ')}] ` +
    `are not ${operation === 'insert' ? 'createable' : 'updateable'}.`
  );
}

/**
 * One object of a run the connected user may not write as the run would: the
 * whole object when `deniedFields` is empty, else those of its fields.
 */
export interface CrudFlsDenial {
  objectApiName: string;
  operation: CrudOperation;
  deniedFields: readonly string[];
}

/**
 * Every refusal of a run's check in one sentence, under the guard's code: a
 * run that checked its objects one at a time, while it wrote, said the first
 * one it could not write after the ones before it were written, and the next
 * after the user fixed that one and ran it again.
 */
export function crudFlsDenials(denials: readonly CrudFlsDenial[]): string {
  const parts = denials.map((d) =>
    d.deniedFields.length > 0
      ? `fields [${d.deniedFields.join(', ')}] of '${d.objectApiName}' are not ` +
        `${d.operation === 'insert' ? 'createable' : 'updateable'}`
      : `User lacks '${d.operation}' permission on '${d.objectApiName}'`,
  );
  return `${CRUD_FLS_DENIED}: nothing was written, as the connected user may not write all it would: ${parts.join('; ')}.`;
}

/** Result of a CRUD/FLS permission check. */
export interface CrudFlsCheckResult {
  /** Whether the operation is allowed. */
  allowed: boolean;
  /** Reason the operation is denied (empty if allowed). */
  reason: string;
  /** Fields that fail FLS for the requested operation (empty for delete). */
  deniedFields: string[];
}

/** What a describe says of who writes a field; a flag it leaves out is not held against the field. */
export interface FieldAccess {
  type?: string | undefined;
  createable?: boolean | undefined;
  updateable?: boolean | undefined;
  permissionable?: boolean | undefined;
  calculated?: boolean | undefined;
  autoNumber?: boolean | undefined;
}

/**
 * Whether a describe says a field is read-only for everyone, rather than for
 * this user.
 *
 * `createable`/`updateable` collapse both cases into one false, which is why
 * the first fix for the restore failure reached for a list of field names. The describe
 * does carry the distinction, in four independent shapes:
 *
 * - not `permissionable` — FLS cannot be set on it at all, which is what
 *   audit fields (CreatedDate, SystemModstamp, IsDeleted) look like;
 * - `calculated` — a formula or roll-up, computed on read;
 * - `autoNumber` — assigned by Salesforce;
 * - `address` / `location` — compound fields, written through their parts.
 *
 * It does not carry it for every field. A case's `ClosedDate`, an
 * opportunity's `ExpectedRevenue`, a campaign's counts are Salesforce's to
 * write and described as a field closed to the user is: permissionable,
 * neither createable nor updateable. Nor do the org's permissions tell them
 * apart: Edit is given on the last two, and changes nothing. So what is not
 * read-only here may be either ({@link closedToUser}), and an act that can do
 * without the field goes on and names it, rather than refuse.
 */
export function nobodyWrites(field: FieldAccess): boolean {
  return (
    field.permissionable === false ||
    field.calculated === true ||
    field.autoNumber === true ||
    field.type === 'address' ||
    field.type === 'location'
  );
}

/**
 * Whether the user may write a field in no way, and the describe does not say
 * that nobody does: one closed to them, or one Salesforce writes itself and
 * describes the same. See {@link nobodyWrites}.
 */
export function closedToUser(field: FieldAccess): boolean {
  return field.createable === false && field.updateable === false && !nobodyWrites(field);
}

/** Function that fetches an ObjectDescribe for a given object API name. */
export type DescribeFetchFn = (objectApiName: string) => Promise<ObjectDescribe | undefined>;

/**
 * Verifies CRUD and FLS permissions before DML operations using the
 * Salesforce Object Describe metadata.
 *
 * This guard should be called immediately before executing DML to ensure
 * the running user has the required object-level and field-level permissions.
 */
export class CrudFlsGuard {
  private readonly fetchDescribe: DescribeFetchFn;

  constructor(fetchDescribe: DescribeFetchFn) {
    this.fetchDescribe = fetchDescribe;
  }

  /**
   * Check CRUD permission for an object-level operation.
   * @param objectApiName - Salesforce object API name (e.g. 'Account').
   * @param operation - The DML operation to verify.
   * @returns Check result indicating whether the operation is allowed.
   */
  async checkCrudPermission(
    objectApiName: string,
    operation: CrudOperation,
  ): Promise<CrudFlsCheckResult> {
    const describe = await this.fetchDescribe(objectApiName);
    if (!describe) {
      return {
        allowed: false,
        reason: `Object describe not available for '${objectApiName}'. Cannot verify CRUD permissions.`,
        deniedFields: [],
      };
    }

    const allowed = this.isOperationAllowed(describe, operation);
    if (!allowed) {
      return {
        allowed: false,
        reason: `${CRUD_FLS_DENIED}: User lacks '${operation}' permission on '${objectApiName}'.`,
        deniedFields: [],
      };
    }

    return { allowed: true, reason: '', deniedFields: [] };
  }

  /**
   * Check CRUD permission at the object level AND FLS for specific fields.
   * @param objectApiName - Salesforce object API name.
   * @param operation - The DML operation to verify.
   * @param fieldNames - Field API names included in the DML payload.
   * @returns Check result including any fields that fail FLS.
   */
  async checkCrudAndFls(
    objectApiName: string,
    operation: CrudOperation,
    fieldNames: string[],
  ): Promise<CrudFlsCheckResult> {
    const crudResult = await this.checkCrudPermission(objectApiName, operation);
    if (!crudResult.allowed) {
      return crudResult;
    }

    // Delete operations do not require field-level checks
    if (operation === 'delete') {
      return crudResult;
    }

    const describe = await this.fetchDescribe(objectApiName);
    if (!describe) {
      return crudResult;
    }

    const fieldMap = new Map<string, FieldDescribe>();
    for (const field of describe.fields) {
      fieldMap.set(field.name.toLowerCase(), field);
    }

    const deniedFields: string[] = [];
    for (const fieldName of fieldNames) {
      const field = fieldMap.get(fieldName.toLowerCase());
      if (!field) {
        // Unknown field — let Salesforce reject it; not a security concern
        continue;
      }
      if (!this.isFieldAllowed(field, operation)) {
        deniedFields.push(fieldName);
      }
    }

    if (deniedFields.length > 0) {
      return {
        allowed: false,
        reason: flsViolation(objectApiName, deniedFields, operation),
        deniedFields,
      };
    }

    return { allowed: true, reason: '', deniedFields: [] };
  }

  /**
   * Check every object of a run before its first write, and answer each one
   * the user may not write as asked: the object, or the fields of it the
   * check names. Nothing when all of them may be written.
   */
  async deniedOf(
    requests: ReadonlyArray<{
      objectApiName: string;
      operation: CrudOperation;
      fieldNames: string[];
    }>,
  ): Promise<CrudFlsDenial[]> {
    const denials: CrudFlsDenial[] = [];
    for (const { objectApiName, operation, fieldNames } of requests) {
      const check = await this.checkCrudAndFls(objectApiName, operation, fieldNames);
      if (!check.allowed) {
        denials.push({ objectApiName, operation, deniedFields: check.deniedFields });
      }
    }
    return denials;
  }

  /**
   * Split a payload's fields into the ones this org can write and the rest.
   *
   * `checkCrudAndFls` answers "may the user write ALL of these?", which is the
   * right question for a payload the user composed. It is the wrong question
   * for a restore: a backup is a verbatim `SELECT FIELDS(ALL)` snapshot, so it
   * always carries CreatedDate, SystemModstamp, formulas, roll-ups and compound
   * fields — none of them writable by anyone. Asking the all-or-nothing question
   * about that payload made every single restore fail, and the first
   * fix for it hard-coded ten field names, which misses every formula and
   * compound field the same way.
   *
   * The describe already knows. Callers strip `skipped` from the payload and
   * are expected to REPORT it: a restore that quietly drops fields is a
   * different lie from the one this replaces.
   *
   * @param objectApiName - Salesforce object API name.
   * @param operation - The DML operation to verify.
   * @param fieldNames - Field API names present in the payload.
   * @returns Writable field names, and the ones to strip: `skipped`, which
   *   the org writes itself, and, for an update, `createOnly`, which a user
   *   sets on a new record and no one changes afterwards. `denied` are the
   *   ones this user may not write, some of which nobody does
   *   ({@link closedToUser}). Unknown fields stay in `writable`: Salesforce
   *   rejects them itself, and that is not a permission decision to make
   *   locally.
   */
  async partitionWritableFields(
    objectApiName: string,
    operation: CrudOperation,
    fieldNames: string[],
  ): Promise<{ writable: string[]; skipped: string[]; createOnly: string[]; denied: string[] }> {
    const describe = await this.fetchDescribe(objectApiName);
    if (!describe) {
      return { writable: [...fieldNames], skipped: [], createOnly: [], denied: [] };
    }

    const fieldMap = new Map<string, FieldDescribe>();
    for (const field of describe.fields) {
      fieldMap.set(field.name.toLowerCase(), field);
    }

    const writable: string[] = [];
    const skipped: string[] = [];
    const createOnly: string[] = [];
    const denied: string[] = [];
    for (const fieldName of fieldNames) {
      const field = fieldMap.get(fieldName.toLowerCase());
      if (!field || this.isFieldAllowed(field, operation)) {
        writable.push(fieldName);
      } else if (nobodyWrites(field)) {
        skipped.push(fieldName);
      } else if (operation === 'update' && field.createable) {
        createOnly.push(fieldName);
      } else {
        denied.push(fieldName);
      }
    }
    return { writable, skipped, createOnly, denied };
  }

  /** Check object-level CRUD permission from the describe metadata. */
  private isOperationAllowed(describe: ObjectDescribe, operation: CrudOperation): boolean {
    switch (operation) {
      case 'insert':
        return describe.createable;
      case 'update':
        return describe.updateable;
      case 'upsert':
        return describe.createable && describe.updateable;
      case 'delete':
        return describe.deletable;
    }
  }

  /** Check field-level security for a single field and operation. */
  private isFieldAllowed(field: FieldDescribe, operation: CrudOperation): boolean {
    switch (operation) {
      case 'insert':
        return field.createable;
      case 'update':
        return field.updateable;
      case 'upsert':
        return field.createable || field.updateable;
      case 'delete':
        return true;
    }
  }
}
