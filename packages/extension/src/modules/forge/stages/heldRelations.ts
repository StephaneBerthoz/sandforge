/**
 * The relations of contacts to accounts a run holds back, as its gate counts
 * them: a contact that goes in without its account is private, and the write
 * holds its relations back (`PrivateContacts`), in a dry run as in a run.
 *
 * Counted among the records to write, they held a run to `--max-total`, to
 * the target's storage and to its requests for rows it never sent. They are
 * left out of the count and said beside it (`leftOut.withoutAccount`).
 *
 * Left out only where the gate can tell, never counting fewer than the run
 * writes. A relation stays counted when its contact may be the target's own,
 * which may have an account: the run upserts, or the contact holds a value in
 * a field the target keeps unique, which a write can link it by. So does one
 * whose contact names an account the run read, which it may yet write.
 */
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
} from '../../../core/common/platformRecords.js';
import type { ForgeWriteBoundary } from '../ForgeExecutor.js';

/** An object as the gate is shown it: the rows to write, and those left out. */
type GateObject = ForgeWriteBoundary['objects'][number];
type Row = GateObject['rows'][number];

/** What the gate knows of the run. */
export interface RunAtTheGate {
  /** The target's id of a record linked or written already. */
  readonly remapper: { get(sourceId: string): string | undefined };
  /** The source ids the run read. */
  readonly idsRead: { has(sourceId: string): boolean };
  readonly config: {
    readonly referenceFallback: 'nullify' | 'keep';
    readonly expandOrphanParents: boolean;
    readonly upsertMode: 'auto' | 'off';
    readonly fieldMappings: Readonly<Record<string, Readonly<Record<string, string>>>>;
  };
}

/** Whether a row holds a value in `field`. */
function holds(row: Row, field: string): boolean {
  const value = row[field];
  return value !== undefined && value !== null && value !== '';
}

/** The target's describe of an object, its unique fields among them, or why it was not read. */
type TargetFields =
  | { ok: true; sets: { fields: ReadonlyArray<{ name: string; unique?: boolean }> } }
  | { ok: false; error: unknown };

/** `objects`, less the relations the write holds back for a contact without an account. */
export async function withoutHeldRelations(
  objects: GateObject[],
  run: RunAtTheGate,
  targetFieldsOf: (objectApiName: string) => Promise<TargetFields>,
): Promise<GateObject[]> {
  const { config } = run;
  const rowsOf = (name: string): readonly Row[] =>
    objects.find((object) => object.objectApiName === name)?.rows ?? [];
  const contacts = rowsOf(CONTACT);
  if (
    rowsOf(ACCOUNT_CONTACT_RELATION).length === 0 ||
    contacts.length === 0 ||
    config.upsertMode === 'auto' ||
    config.expandOrphanParents ||
    // A run that carries ids as read empties the lookup at an object it writes alone.
    (config.referenceFallback === 'keep' && rowsOf(ACCOUNT).length === 0)
  ) {
    return objects;
  }
  const target = await targetFieldsOf(CONTACT);
  if (!target.ok) return objects;
  const unique = target.sets.fields.filter((field) => field.unique === true);
  const renamed = Object.values(config.fieldMappings[CONTACT] ?? {});
  if (renamed.some((to) => to === 'AccountId' || unique.some(({ name }) => name === to))) {
    return objects;
  }
  const withoutTheirAccount = new Set<string>();
  for (const contact of contacts) {
    const account = contact['AccountId'];
    if (typeof account !== 'string' || account === '') continue;
    if (run.idsRead.has(account) || run.remapper.get(account) !== undefined) continue;
    if (unique.some(({ name }) => holds(contact, name))) continue;
    withoutTheirAccount.add(String(contact['Id']));
  }
  if (withoutTheirAccount.size === 0) return objects;
  return objects.map((object) => {
    if (object.objectApiName !== ACCOUNT_CONTACT_RELATION) return object;
    const rows = object.rows.filter((row) => !withoutTheirAccount.has(String(row['ContactId'])));
    const withoutAccount = object.rows.length - rows.length;
    return withoutAccount === 0
      ? object
      : { ...object, rows, leftOut: { ...object.leftOut, withoutAccount } };
  });
}
