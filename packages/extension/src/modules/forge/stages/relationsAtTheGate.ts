/**
 * The relations of contacts to accounts a clone's gate does not count, as the
 * run does not send them: those it holds back for a contact without an account
 * (`withoutHeldRelations`), and the direct one of each contact, which the
 * platform writes as it takes the contact with its account. The write finds
 * that one in the target and links to it (`DirectRelations`), a simulation
 * says it "would be written by the platform with their contact".
 *
 * Counted among the records to write, they held a run to `--max-total`, to the
 * target's storage and to its requests for rows it never sent: a clone of an
 * account and its hundred contacts said 201 records where it writes 101.
 *
 * Of a clone from records, every row is in hand (`relationsAtTheGate`). Of one
 * read page by page, none is: the source counts them
 * (`directRelationsOfTheTables`).
 *
 * Never fewer than the run writes. A contact the gate counts and the target
 * turns out to hold is linked, not written: that is one record less, and its
 * relation with the account it has here, sent if the target's contact has
 * another, one more at most.
 */

import {
  ACCOUNT_FIELD,
  directRelationsOfContacts,
  idKey,
} from '../../../core/common/directRelations.js';
import {
  ACCOUNT,
  ACCOUNT_CONTACT_RELATION,
  CONTACT,
  CONTACT_FIELD,
} from '../../../core/common/platformRecords.js';
import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { logger } from '../../../logger.js';
import type { ForgeCountedObject, ForgeWriteBoundary } from '../ForgeExecutor.js';
import { withoutHeldRelations, type RunAtTheGate } from './heldRelations.js';
import {
  countOut,
  platformRowsOfTheTables,
  sayFewerWritten,
  withoutUntiedRelations,
  type OrgsAtTheGate,
  type RunCountingTables,
  type RunLeavingRows,
} from './platformRowsAtTheGate.js';

/** An object as the gate is shown it: the rows to write, and those left out. */
type GateObject = ForgeWriteBoundary['objects'][number];
type Row = GateObject['rows'][number];
type TargetFieldsOf = Parameters<typeof withoutHeldRelations>[2];

/** What the gate knows of the run. */
interface RunWithRelations extends RunAtTheGate, Omit<RunLeavingRows, 'config'> {
  readonly remapper: RunAtTheGate['remapper'];
  readonly idsRead: RunAtTheGate['idsRead'];
  readonly config: RunAtTheGate['config'] &
    RunLeavingRows['config'] &
    Parameters<typeof sayFewerWritten>[2]['config'];
  readonly onProgress?: Parameters<typeof sayFewerWritten>[2]['onProgress'];
}

/** What asks the target. */
interface TargetAsked extends OrgsAtTheGate {
  queryRecords(orgId: string, soql: string): Promise<Record<string, unknown>[]>;
}

/** The id a row holds in `field`, none when empty. */
function idIn(row: Row, field: string): string | undefined {
  const value = row[field];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** Whether the run writes `field` of an object under its own name, and nothing else in it. */
function writesAsItIs(
  { config }: RunWithRelations,
  objectApiName: string,
  ...fields: readonly string[]
): boolean {
  const left = config.fieldExclusions[objectApiName] ?? [];
  const renamed = Object.entries(config.fieldMappings[objectApiName] ?? {}).flat();
  return !fields.some((field) => left.includes(field) || renamed.includes(field));
}

/** `objects`, less the relations of contacts and of emails the run sends none of. */
export async function relationsAtTheGate(
  objects: GateObject[],
  run: RunWithRelations,
  targetFieldsOf: TargetFieldsOf,
  target: TargetAsked,
): Promise<GateObject[]> {
  const toWrite = await withoutUntiedRelations(
    await withoutDirectRelations(
      await withoutHeldRelations(objects, run, targetFieldsOf),
      run,
      target,
    ),
    run,
    target,
  );
  sayFewerWritten(objects, toWrite, run);
  return toWrite;
}

async function withoutDirectRelations(
  objects: GateObject[],
  run: RunWithRelations,
  target: TargetAsked,
): Promise<GateObject[]> {
  const relations = objects.find((object) => object.objectApiName === ACCOUNT_CONTACT_RELATION);
  if (
    !relations ||
    relations.rows.length === 0 ||
    !writesAsItIs(run, CONTACT, ACCOUNT_FIELD) ||
    !writesAsItIs(run, ACCOUNT_CONTACT_RELATION, ACCOUNT_FIELD, CONTACT_FIELD)
  ) {
    return objects;
  }
  /** The account each contact the run creates goes in with, by the contact's id. */
  const accountOf = new Map<string, string>();
  for (const contact of objects.find((object) => object.objectApiName === CONTACT)?.rows ?? []) {
    const [id, account] = [idIn(contact, 'Id'), idIn(contact, ACCOUNT_FIELD)];
    if (id === undefined || account === undefined) continue;
    if (!run.idsRead.has(account) && run.remapper.get(account) === undefined) continue;
    accountOf.set(idKey(id), idKey(account));
  }
  const direct = new Set<Row>();
  /** The relations of contacts a part before this one wrote, by the target's ids of the two. */
  const written = new Map<string, Row[]>();
  const contacts = new Set<string>();
  const both = (contact: unknown, account: unknown): string =>
    `${idKey(String(contact))} ${idKey(String(account))}`;
  for (const row of relations.rows) {
    const [contact, account] = [idIn(row, CONTACT_FIELD), idIn(row, ACCOUNT_FIELD)];
    if (contact === undefined || account === undefined) continue;
    const goesInWith = accountOf.get(idKey(contact));
    if (goesInWith !== undefined) {
      if (goesInWith === idKey(account)) direct.add(row);
      continue;
    }
    const [contactThere, accountThere] = [run.remapper.get(contact), run.remapper.get(account)];
    if (contactThere === undefined || accountThere === undefined) continue;
    contacts.add(contactThere);
    const key = both(contactThere, accountThere);
    written.set(key, [...(written.get(key) ?? []), row]);
  }
  if (contacts.size > 0) {
    // What the target will not say leaves them counted: the run writes no more.
    const held = await directRelationsOfContacts(
      (soql) => target.queryRecords(run.targetOrgId, soql),
      [...contacts],
      [],
    ).catch(() => []);
    for (const relation of held) {
      const rows = written.get(both(relation[CONTACT_FIELD], relation[ACCOUNT_FIELD]));
      for (const row of rows ?? []) direct.add(row);
    }
  }
  if (direct.size === 0) return objects;
  const { leftOut } = relations;
  const counted: GateObject = {
    ...relations,
    rows: relations.rows.filter((row) => !direct.has(row)),
    leftOut: { ...leftOut, byThePlatform: (leftOut?.byThePlatform ?? 0) + direct.size },
  };
  return objects.map((object) => (object === relations ? counted : object));
}

/**
 * Of a run that counts its tables before it reads one, the rows it leaves to
 * the platform, counted out of what its gate is shown and said apart: the
 * direct relations of contacts, then what `platformRowsAtTheGate.ts` tells.
 *
 * @returns The requests it sent the source.
 */
export async function platformRowsOfTheRun(
  objects: Array<CountedAtTheGate & Parameters<typeof platformRowsOfTheTables>[0][number]>,
  readInPart: ReadonlySet<string>,
  run: RunByPages & RunCountingTables,
  orgs: OrgsAtTheGate,
): Promise<number> {
  return (
    (await directRelationsOfTheTables(objects, readInPart, run, orgs)) +
    (await platformRowsOfTheTables(objects, readInPart, run, orgs))
  );
}

/** An object counted at the gate of a run read page by page. */
interface CountedAtTheGate {
  objectApiName: string;
  counted: ForgeCountedObject;
  leftOut?: GateObject['leftOut'];
}

/** What the gate of such a run knows of it. */
interface RunByPages {
  readonly sourceOrgId: string;
  /** The objects a sample's plan counted these relations of already. */
  readonly sample?: { readonly drawn: { has(objectApiName: string): boolean } } | undefined;
  readonly config: {
    readonly objectSoqlFilters?: Readonly<Record<string, string>>;
    readonly stream?: {
      readonly everything?: boolean;
      readonly resumeAfter: ReadonlyMap<string, { readonly lastId: string }>;
    };
  };
}

const SALESFORCE_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/**
 * Of a clone read page by page that writes the contacts, the same relations
 * (`IsDirect`), counted out of what its gate is shown and said apart
 * (`leftOut.byThePlatform`). The rows the gate held back or left aside
 * already, which may be such relations, are taken off them, said too few
 * rather than too many. A count the source refuses counts nothing out.
 *
 * Run for real on a whole org, its dry run counted 3473 relations to write
 * and a Bulk API job for them; the run linked 3472 and wrote one, by REST.
 * A clone of some tables counted them still, its filters on the contacts and
 * the accounts now told in the count: a relation outside either is held back.
 *
 * @param objects - What the gate is shown, whose relations are counted anew.
 * @returns The requests it sent: one count, or none.
 */
export async function directRelationsOfTheTables(
  objects: CountedAtTheGate[],
  readInPart: ReadonlySet<string>,
  run: RunByPages,
  { countRecords }: { countRecords?: (orgId: string, soql: string) => Promise<number> },
): Promise<number> {
  const { config } = run;
  if (run.sample?.drawn.has(ACCOUNT_CONTACT_RELATION)) return 0;
  const relations = objects.find((object) => object.objectApiName === ACCOUNT_CONTACT_RELATION);
  if (!relations || relations.counted.rows <= 0) return 0;
  if (!objects.some((object) => object.objectApiName === CONTACT)) return 0;
  if (readInPart.has(CONTACT) || readInPart.has(ACCOUNT_CONTACT_RELATION)) return 0;
  if (!countRecords) return 0;
  const resumed = config.stream?.resumeAfter.get(ACCOUNT_CONTACT_RELATION);
  const filterOf = (objectApiName: string): string | undefined =>
    config.objectSoqlFilters?.[objectApiName];
  const own = filterOf(ACCOUNT_CONTACT_RELATION);
  // The gate of the whole org told already the rows outside a filter.
  const parents =
    config.stream?.everything === true
      ? []
      : [
          [CONTACT_FIELD, CONTACT, filterOf(CONTACT)],
          [ACCOUNT_FIELD, ACCOUNT, filterOf(ACCOUNT)],
        ];
  const terms = [
    ...(own ? [`(${own})`] : []),
    ...(resumed && SALESFORCE_ID.test(resumed.lastId) ? [`Id > '${resumed.lastId}'`] : []),
    ...parents.flatMap(([field, parent, filter]) =>
      filter ? [`${field} IN (SELECT Id FROM ${parent} WHERE ${filter})`] : [],
    ),
    'IsDirect = true',
  ];
  let direct: number;
  try {
    direct = await countRecords(
      run.sourceOrgId,
      `SELECT COUNT() FROM ${ACCOUNT_CONTACT_RELATION} WHERE ${terms.join(' AND ')}`,
    );
  } catch (err) {
    logger.warn(
      `[forge] the relations the platform writes with the contacts could not be counted at the gate: ${extractErrorMessage(err)}`,
    );
    return 1;
  }
  const leftOut = relations.leftOut;
  const heldAlready =
    (leftOut?.writtenBefore ?? 0) +
    (leftOut?.withoutParent ?? 0) +
    (leftOut?.noParentInSource ?? 0) +
    (leftOut?.outsideFilter ?? 0);
  countOut(relations, direct - heldAlready);
  return 1;
}
