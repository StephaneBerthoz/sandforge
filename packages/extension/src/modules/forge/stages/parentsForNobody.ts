/**
 * The parents a run read by id for rows that cannot be written without them,
 * none of which goes in: not written either.
 *
 * Every row of a clone from records is read before the first is written, the
 * parents named outside it by their ids alone, and those are written ahead of
 * the rows that need them. Run for real, the target refused the account a
 * clone started from, held back its relations, and took the contacts read for
 * them alone: records of people nobody asked for, tied to nothing.
 *
 * A row does not go when it was refused or held back, when its object failed,
 * when a lookup it may not leave empty names such a record
 * (`rowsThatNeedOne`), or when it is the relation of a contact the target
 * would hold without an account (`contactsLeftOut`). Any other row that names
 * the parent, through whichever lookup, keeps it in the write.
 */

import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
} from '../../../core/common/platformRecords.js';
import type { FieldInfo } from '../ForgeExecutor.js';
import type { HeldRelation } from '../privateContacts.js';
import type { ContactsLeftOut, ContactsOfARun } from './contactsLeftOut.js';
import { rowsThatNeedOne, type RecordsNotWritten } from './recordsNotWritten.js';

type Row = Readonly<Record<string, unknown>>;

/** What of a run tells whether its rows go in. */
export interface RowsOfARun extends ContactsOfARun {
  /** Whether every row is read before one is written: `preread` holds them all. */
  readonly readsEverythingFirst: boolean;
  /** The rows read, by object. */
  readonly preread: ReadonlyMap<
    string,
    { readonly fieldInfos: readonly FieldInfo[]; readonly records: readonly Row[] }
  >;
  /** Per object, the ids asked for because rows need them. */
  readonly askedForRowsThatNeedThem: ReadonlyMap<string, ReadonlySet<string>>;
  readonly failedObjects: ReadonlySet<string>;
  readonly failedInPart: ReadonlySet<string>;
  readonly notWritten: Pick<RecordsNotWritten, 'has' | 'forNobody'>;
  readonly privateContacts: {
    readonly leftOut: ContactsLeftOut;
    leaveOut(contacts: ReadonlyMap<string, string>): void;
  };
}

/** What asks the orgs. */
export interface OrgsAsked {
  describeFields(orgId: string, objectApiName: string): Promise<FieldInfo[]>;
  queryRecords(orgId: string, soql: string): Promise<Record<string, unknown>[]>;
}

/** The id a row holds in `field`. */
function idIn(row: Row, field = 'Id'): string | undefined {
  const id = row[field];
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/** The rows of a run that do not go in, by source id, found by passes until one finds none. */
class RowsThatStayOut {
  readonly ids: Set<string>;

  constructor(
    private readonly run: RowsOfARun,
    private readonly orgs: OrgsAsked,
  ) {
    this.ids = new Set(run.notWritten.forNobody);
  }

  /** Whether a record does not go in, as far as is told. */
  has(objectApiName: string, id: string): boolean {
    if (this.run.remapper.get(id) !== undefined) return false;
    return (
      this.ids.has(id) ||
      this.run.notWritten.has(objectApiName, id) ||
      (this.run.failedObjects.has(objectApiName) && !this.run.failedInPart.has(objectApiName))
    );
  }

  /** The rows of an object that still go, or are in the target. */
  going(objectApiName: string): readonly Row[] {
    const rows = this.run.preread.get(objectApiName)?.records ?? [];
    return rows.filter((row) => !this.has(objectApiName, idIn(row) ?? ''));
  }

  /** Add the rows that cannot go without one that stays out. */
  async addWhatNeedsThem(): Promise<void> {
    const { run } = this;
    for (let found = true; found;) {
      found = false;
      for (const [objectApiName, { fieldInfos }] of run.preread) {
        const lookups = fieldInfos.filter(
          ({ isReference, referenceTo }) => isReference && referenceTo?.length === 1,
        );
        // Those that name one that stays out alone: the target is asked its
        // describe for them, and for nothing in a run that lost no row.
        const rows = this.going(objectApiName).filter(
          (row) =>
            run.remapper.get(idIn(row) ?? '') === undefined &&
            lookups.some(({ name, referenceTo = [] }) => {
              const id = idIn(row, name);
              return id !== undefined && this.has(referenceTo[0], id);
            }),
        );
        if (rows.length === 0) continue;
        const targetFields = await this.fieldsInTheTarget(objectApiName);
        const createable = targetFields && new Set(createableOf(targetFields));
        const renamed = run.config.fieldMappings[objectApiName] ?? {};
        const excluded = run.config.fieldExclusions[objectApiName] ?? [];
        const sent = new Set(createableOf(fieldInfos));
        const held = rowsThatNeedOne({
          objectApiName,
          fieldInfos,
          targetFields,
          rows,
          notWritten: this,
          failedInPart: run.failedObjects,
          inTarget: (id) => run.remapper.get(id) !== undefined,
          carried: (field) =>
            sent.has(field) &&
            (createable?.has(field) ?? true) &&
            !excluded.includes(field) &&
            renamed[field] === undefined,
          upserts: run.config.upsertMode === 'auto' && fieldInfos.some((field) => field.externalId),
        });
        for (const index of held.keys()) {
          const id = idIn(rows[index]);
          if (id === undefined || this.ids.has(id)) continue;
          this.ids.add(id);
          found = true;
        }
      }
    }
  }

  private fieldsInTheTarget(objectApiName: string): Promise<FieldInfo[] | undefined> {
    return this.orgs
      .describeFields(this.run.targetOrgId, objectApiName)
      .catch((): undefined => undefined);
  }
}

/** The names of the fields an insert may send. */
function createableOf(fields: readonly FieldInfo[]): string[] {
  return fields.flatMap((field) => (field.createable ? [field.name] : []));
}

/**
 * The relations of contacts the target would hold without an account, of
 * those that name a parent read by id, with those contacts and the account
 * each names.
 */
async function relationsRefused(
  run: RowsOfARun,
  orgs: OrgsAsked,
  out: RowsThatStayOut,
): Promise<{ relations: string[]; contacts: ReadonlyMap<string, string> }> {
  const asked = (objectApiName: string, id: string | undefined): boolean =>
    id !== undefined && run.askedForRowsThatNeedThem.get(objectApiName)?.has(id) === true;
  const relations = out
    .going(ACCOUNT_CONTACT_RELATION)
    .filter(
      (row) =>
        run.remapper.get(idIn(row) ?? '') === undefined &&
        (asked(CONTACT, idIn(row, 'ContactId')) || asked(ACCOUNT, idIn(row, 'AccountId'))),
    );
  const named = new Set(relations.map((row) => idIn(row, 'ContactId')));
  const contacts = out
    .going(CONTACT)
    .filter((row) => named.has(idIn(row)) && run.remapper.get(idIn(row) ?? '') === undefined);
  if (contacts.length === 0) return { relations: [], contacts: new Map() };
  const accounts = new Set(out.going(ACCOUNT).map((row) => idIn(row)));
  const refused = await run.privateContacts.leftOut.among(
    async () => contacts,
    (account) => run.remapper.get(account) !== undefined || accounts.has(account),
    run,
    orgs,
  );
  return {
    relations: relations.flatMap((row) =>
      refused.has(idIn(row, 'ContactId') ?? '') ? [idIn(row) ?? ''] : [],
    ),
    contacts: refused,
  };
}

/**
 * Of `rows`, those of `objectApiName` about to be written, by index, the
 * parents read by id of which no row that goes in, or is in the target, holds
 * the id: held back with why. The target is asked nothing while no row stays
 * out and none is the relation of a contact without its account.
 */
export async function parentsForNobody(
  run: RowsOfARun,
  orgs: OrgsAsked,
  objectApiName: string,
  rows: readonly Row[],
): Promise<Map<number, HeldRelation>> {
  const held = new Map<number, HeldRelation>();
  const asked = run.askedForRowsThatNeedThem.get(objectApiName);
  if (!run.readsEverythingFirst || !asked || !rows.some((row) => asked.has(idIn(row) ?? '')))
    return held;
  const out = new RowsThatStayOut(run, orgs);
  await out.addWhatNeedsThem();
  const refused = await relationsRefused(run, orgs, out);
  for (const id of refused.relations) out.ids.add(id);
  /** The objects of the rows that name each parent and stay out. */
  const neededBy = new Map<string, Set<string>>();
  for (let found = true; found;) {
    found = false;
    const named = new Set<string>();
    neededBy.clear();
    for (const [name, { fieldInfos, records }] of run.preread) {
      const lookups = fieldInfos.filter((field) => field.isReference);
      for (const row of records) {
        const stays = out.has(name, idIn(row) ?? '');
        for (const { name: field } of lookups) {
          const id = idIn(row, field);
          if (id === undefined || id === idIn(row)) continue;
          if (!stays) named.add(id);
          else if (asked.has(id)) neededBy.set(id, (neededBy.get(id) ?? new Set()).add(name));
        }
      }
    }
    for (const [name, ids] of run.askedForRowsThatNeedThem) {
      for (const id of ids) {
        if (named.has(id) || out.has(name, id) || run.remapper.get(id) !== undefined) continue;
        out.ids.add(id);
        found = true;
      }
    }
  }
  const leftOut = new Map<string, string>();
  rows.forEach((row, index) => {
    const id = idIn(row);
    if (id === undefined || !asked.has(id) || !out.ids.has(id)) return;
    const of = [...(neededBy.get(id) ?? [])].sort().join(', ');
    held.set(index, {
      field: of === '' ? 'Id' : of,
      parentObject: objectApiName,
      reason: forNobodyReason(of),
      forNobody: true,
    });
    const account = refused.contacts.get(id);
    if (account !== undefined) leftOut.set(id, account);
  });
  if (objectApiName === CONTACT) run.privateContacts.leaveOut(leftOut);
  return held;
}

/** Why such a parent is not written, as its sample says it after "Not written: ". */
function forNobodyReason(neededBy: string): string {
  return (
    `read for ${neededBy === '' ? 'records' : `the ${neededBy} records`} that cannot be written ` +
    'without it, and none of them goes in: it would stand in the target for nothing. ' +
    'Their own lines say why.'
  );
}
