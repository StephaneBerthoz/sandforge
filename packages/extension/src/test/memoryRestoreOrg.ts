/**
 * The removal tests' org in miniature (`MemoryRemovalOrg`) whose updates are
 * made: each record's fields set, its `SystemModstamp` and `LastModifiedDate`
 * moved to now, to the second, as modified by the session's user, and every
 * update kept in order — what giving back the values a run wrote over sends.
 * A record a test names in `refuseUpdate` is refused with the answer given,
 * and a field a test names in `heldByChildren` is refused while live records
 * of another object name its record. An update that points a lookup at a
 * record in the recycle bin is refused as the org refused one live, in the
 * words it refuses an update of a record no longer there: `ENTITY_IS_DELETED`,
 * no field named. An order inserted past Draft is refused, and so is a product
 * inserted with no order or under an order past Draft, as the org refused them.
 * Once past all of these, just before it writes, an insert or an update asks
 * the real org's describes whether a user may write its fields so
 * (`realWriteRefusal`): what the survey counts is what this org let through,
 * and a refusal a test told it to answer is the one it answers.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { WriteCondition } from '../core/common/updateUnlessChanged.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from './memoryRemovalOrg.js';

/**
 * The org's refusal of an update of a record in the recycle bin, and of one
 * that sets a lookup to such a record, alike, in a single write as in a
 * collection. An account's parent and a contact's manager set live to
 * records in the bin were answered `{statusCode: ENTITY_IS_DELETED, message:
 * "entity is deleted", fields: []}`: the answer names no field, and tells
 * nothing of which of the two the org no longer has.
 */
function entityIsDeleted(): { statusCode: string; message: string; fields: string[] } {
  return { statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted', fields: [] };
}

/**
 * The org's refusal of an order inserted past Draft, live: a rewind made an
 * activated order again with its status, and was answered so.
 */
const ORDER_MADE_ACTIVATED = {
  statusCode: 'FAILED_ACTIVATION',
  message:
    'Choose a valid status and save your changes. For a new or cloned order, choose Draft. ' +
    "An Activated order's status can't be edited.",
};

/**
 * The org's refusal of an order's product inserted without its order, live:
 * the rewind made the product again once its order was refused.
 */
const ORDER_ITEM_WITHOUT_ORDER = {
  statusCode: 'REQUIRED_FIELD_MISSING',
  message: 'Required fields are missing: [OrderId]',
  fields: ['OrderId'],
};

/**
 * The org's refusal of a product added to an order past Draft, which takes
 * its products only as a draft (`STATUS_LIFECYCLES`): in the words the org
 * refuses a change of an activated order's products with.
 */
const ORDER_ITEM_UNDER_ACTIVATED = {
  statusCode: 'FIELD_INTEGRITY_EXCEPTION',
  message: 'unable to modify activated order',
};

/** See the module's comment. */
export class MemoryRestoreOrg extends MemoryRemovalOrg {
  /** Every update asked, object and records, in order. */
  readonly updates: Array<{ objectApiName: string; records: Array<Record<string, unknown>> }> = [];
  /** Records whose update the org refuses, with its answer. */
  readonly refuseUpdate = new Map<string, { statusCode: string; message: string }>();
  /**
   * Values a field no longer takes, by field: an update that sends one is
   * refused, naming the field, as a REST collection does — a restricted
   * picklist value deactivated since.
   */
  readonly refuseValue = new Map<string, { value: unknown; statusCode: string; message: string }>();
  /**
   * Whether a record holding several refused values is refused for the first
   * alone, as a real org refuses two values of restricted picklists: the next
   * is said once the first is no longer sent.
   */
  refusesOneAtATime = false;
  /**
   * Fields of an object the org refuses to write while live records of
   * another object name the record, refused naming the fields, as a REST
   * collection does: seen live, an opportunity's price book cannot change
   * while it has products, and its amount is theirs to add up.
   */
  readonly heldByChildren: Array<{
    objectApiName: string;
    fields: readonly string[];
    childSObject: string;
    /** The child's field that names the record. */
    field: string;
    statusCode: string;
    message: string;
  }> = [];

  /** The refusals of {@link heldByChildren} an update of `record` meets now. */
  private heldOf(
    objectApiName: string,
    record: Record<string, unknown>,
  ): Array<{ statusCode: string; message: string; fields: string[] }> {
    const key = String(record.Id).slice(0, 15);
    return this.heldByChildren.flatMap((rule) => {
      if (rule.objectApiName !== objectApiName) return [];
      const fields = rule.fields.filter((field) => field in record);
      if (fields.length === 0) return [];
      const held = this.all(rule.childSObject).some((child) => {
        const parent = child[rule.field];
        return typeof parent === 'string' && parent.slice(0, 15) === key;
      });
      return held ? [{ statusCode: rule.statusCode, message: rule.message, fields }] : [];
    });
  }

  /** Every insert asked, object and records, in order. */
  readonly creates: Array<{ objectApiName: string; records: Array<Record<string, unknown>> }> = [];
  /**
   * Why the org refuses to make a record, as a test says, or nothing: a
   * validation rule added since, say.
   */
  refuseCreate?: (
    objectApiName: string,
    record: Readonly<Record<string, unknown>>,
  ) => { statusCode: string; message: string } | undefined;
  /** Records made, to number the ids the org gives them. */
  private made = 0;

  /**
   * Insert records as a REST collection does, one answer per record in their
   * order: each made with a new id of its object's prefix, dated now, to the
   * second, as created and last modified by the session's user. A lookup
   * naming a record in the recycle bin is refused as an update setting one
   * is, naming no field, as the org refused an account made under a parent
   * in the bin live; one naming a record of an object the org holds that is
   * gone past the bin, `INVALID_CROSS_REFERENCE_KEY`.
   */
  async create(objectApiName: string, records: Array<Record<string, unknown>>): Promise<unknown> {
    this.requests++;
    this.creates.push({ objectApiName, records: records.map((record) => ({ ...record })) });
    const prefix = this.prefixOf(objectApiName);
    return records.map((record) => {
      const told =
        this.refuseCreate?.(objectApiName, record) ?? this.orderRefusal(objectApiName, record);
      if (told) return { success: false, errors: [told] };
      const dangling = Object.entries(record).find(
        ([, value]) => this.namesKnownRecord(value) && !this.isLive(String(value)),
      );
      if (dangling && this.namesBinned(dangling[1])) {
        return { success: false, errors: [entityIsDeleted()] };
      }
      if (dangling) {
        return {
          success: false,
          errors: [
            {
              statusCode: 'INVALID_CROSS_REFERENCE_KEY',
              message: `invalid cross reference id`,
              fields: [dangling[0]],
            },
          ],
        };
      }
      const real =
        this.realWriteRefusal(objectApiName, 'create', record) ??
        this.relationRefusal(objectApiName, record);
      if (real) return { success: false, errors: [real] };
      const id = `${prefix}N${String(++this.made).padStart(11, '0')}AAA`;
      this.add(objectApiName, {
        ...record,
        Id: id,
        CreatedById: MEMORY_ORG_USER,
        LastModifiedById: MEMORY_ORG_USER,
      });
      this.dateAbove(objectApiName, { ...record, Id: id }, MEMORY_ORG_USER);
      return { id, success: true, errors: [] };
    });
  }

  /**
   * What the org refuses an insert of an order or of its product for, as it
   * refused them live: an order past Draft — its status's category as the
   * org's `OrderStatus` rows say it, `Activated` alone past Draft where it
   * holds none —, a product with no order, and one under an order past Draft.
   */
  private orderRefusal(
    objectApiName: string,
    record: Readonly<Record<string, unknown>>,
  ): { statusCode: string; message: string; fields?: string[] } | undefined {
    const pastDraft = (status: unknown): boolean => {
      if (typeof status !== 'string' || status === '') return false;
      const row = this.all('OrderStatus').find((held) => held.ApiName === status);
      return row ? row.StatusCode !== 'Draft' : status === 'Activated';
    };
    if (objectApiName === 'Order') {
      return pastDraft(record.Status) ? ORDER_MADE_ACTIVATED : undefined;
    }
    if (objectApiName !== 'OrderItem') return undefined;
    const orderId = record.OrderId;
    if (typeof orderId !== 'string' || orderId === '') return ORDER_ITEM_WITHOUT_ORDER;
    const order = this.liveRow('Order', orderId);
    return order && pastDraft(order.Status) ? ORDER_ITEM_UNDER_ACTIVATED : undefined;
  }

  /** A contact has one relation to an account at most: the org refuses a second, in its words. */
  private relationRefusal(
    objectApiName: string,
    { ContactId: contact, AccountId: account }: Readonly<Record<string, unknown>>,
  ): { statusCode: string; message: string } | undefined {
    if (objectApiName !== 'AccountContactRelation') return undefined;
    const held = this.all(objectApiName).some(
      (relation) => relation.ContactId === contact && relation.AccountId === account,
    );
    return held
      ? {
          statusCode: 'DUPLICATE_VALUE',
          message: 'This contact already has a relationship with this account.',
        }
      : undefined;
  }

  /** The key prefix of an object's records, from one it holds or held. */
  private prefixOf(objectApiName: string): string {
    const held = [...this.all(objectApiName), ...this.inBin(objectApiName)][0];
    return held ? held.Id.slice(0, 3) : 'a0X';
  }

  /** Whether `value` is an id of an object whose records the org holds or held. */
  private namesKnownRecord(value: unknown): boolean {
    if (typeof value !== 'string' || !/^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/.test(value)) {
      return false;
    }
    return this.knownPrefixes().has(value.slice(0, 3));
  }

  /** The prefixes of the records the org holds, live or in the bin. */
  private knownPrefixes(): Set<string> {
    const prefixes = new Set<string>();
    for (const name of this.objectNames()) {
      for (const row of [...this.all(name), ...this.inBin(name)]) prefixes.add(row.Id.slice(0, 3));
    }
    return prefixes;
  }

  /** Whether a record of any object is live, by either length of its id. */
  private isLive(id: string): boolean {
    return this.objectNames().some((name) => this.liveRow(name, id) !== undefined);
  }

  override async update(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
    condition?: WriteCondition,
  ): Promise<unknown> {
    this.requests++;
    this.updates.push({ objectApiName, records: records.map((record) => ({ ...record })) });
    return records.map((record) => {
      const id = String(record.Id);
      const refusal = this.refuseUpdate.get(id);
      if (refusal) return { id, success: false, errors: [refusal] };
      const fields = [...this.refuseValue].filter(
        ([field, { value }]) => field in record && record[field] === value,
      );
      if (fields.length > 0) {
        return {
          id,
          success: false,
          errors: fields
            .slice(0, this.refusesOneAtATime ? 1 : undefined)
            .map(([field, { statusCode, message }]) => ({
              statusCode,
              message,
              fields: [field],
            })),
        };
      }
      const held = this.heldOf(objectApiName, record);
      if (held.length > 0) return { id, success: false, errors: held };
      // A lookup to a record in the recycle bin, refused as the org refused
      // one live, the record left as it was: in the very words it refuses a
      // record itself deleted, naming no field.
      const binned = Object.entries(record).some(
        ([field, value]) => field !== 'Id' && this.namesBinned(value),
      );
      const row = this.liveRow(objectApiName, id);
      if (binned || !row) return { id, success: false, errors: [entityIsDeleted()] };
      const changed = this.changeRefusal(row, condition);
      if (changed) return { id, success: false, errors: [changed] };
      const real = this.realWriteRefusal(objectApiName, 'update', record);
      if (real) return { id, success: false, errors: [real] };
      // The record keeps its id, whichever length the update named it by.
      Object.assign(row, record, { Id: row.Id });
      this.restampChanged(objectApiName, row, MEMORY_ORG_USER);
      return { id, success: true, errors: [] };
    });
  }
}
