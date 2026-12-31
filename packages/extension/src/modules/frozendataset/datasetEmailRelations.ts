/**
 * The relations of the emails of a frozen dataset: which it keeps, tied to a
 * record it holds, and which a load sends, tied to the copy of that record.
 * See `core/common/emailRelations.ts` for what the platform makes of them.
 */

import {
  RELATION_ADDRESS,
  EMAIL_RELATION,
  TIED_TO,
  emailRelationUntied,
  goesInWithoutItsAddress,
  hasTheListOf,
} from '../../core/common/emailRelations.js';
import {
  EMAIL_MESSAGE,
  type LeftToThePlatform,
  type RowsLeftToThePlatform,
} from '../../core/common/platformRecords.js';

/** Where a relation taken out is noted, and counted for what is said of it. */
type LeftOut = Pick<RowsLeftToThePlatform, 'leaveOutAs'>;

/** A record of a dataset, by the reference its file gives it. */
interface DatasetRecord {
  readonly referenceId: string;
  readonly fields: Record<string, unknown>;
}

const holds = (value: unknown): value is string => typeof value === 'string' && value !== '';

/**
 * Whether a lookup is the one that ties an email's relation to its contact,
 * its lead or its user: the record it names is read with the relation, as a
 * parent it could not go in without is. Left empty, the relation is refused.
 */
export function tiesAnEmail(objectApiName: string, field: string): boolean {
  return objectApiName === EMAIL_RELATION && field === TIED_TO;
}

/**
 * Take out of the rows read the relations of emails tied to a record the
 * dataset does not hold: a user, whom no dataset holds, or a contact out of
 * its objects. A load could tie them to nobody.
 */
export function leaveOutUntiedRelations(
  recordsByObject: ReadonlyMap<string, Map<string, Record<string, unknown>>>,
  leftToThePlatform: LeftOut,
): void {
  const relations = recordsByObject.get(EMAIL_RELATION);
  if (relations === undefined) return;
  for (const [id, row] of relations) {
    const named = row[TIED_TO];
    if (holds(named) && [...recordsByObject.values()].some((bucket) => bucket.has(named))) continue;
    relations.delete(id);
    leftToThePlatform.leaveOutAs(EMAIL_RELATION, id, emailRelationUntied('dataset'));
  }
}

/**
 * How many relations of the emails of a dataset name somebody and give no
 * address, emptied by a rule: the load looks for theirs by whom they name.
 */
export function relationsWithoutAddress(
  objects: ReadonlyArray<{
    readonly objectApiName: string;
    readonly records: readonly DatasetRecord[];
  }>,
): number {
  return objects
    .filter(({ objectApiName }) => objectApiName === EMAIL_RELATION)
    .flatMap(({ records }) => records)
    .filter(({ fields }) => holds(fields[TIED_TO]) && !holds(fields[RELATION_ADDRESS])).length;
}

/** The rows of an object a load would send, by referenceId, and those it links to what the target holds. */
type RowsOfALoad = readonly [
  records: ReadonlyMap<string, readonly DatasetRecord[]>,
  reused: { has(referenceId: string): boolean },
];

/** Whom the relations of a load may name in the target: a record it sends, or one it links. */
function namedInTheTarget(...[records, reused]: RowsOfALoad): (referenceId: unknown) => boolean {
  const sent = new Set([...records.values()].flat().map(({ referenceId }) => referenceId));
  return (id) => sent.has(String(id)) || reused.has(String(id));
}

/**
 * The relations of emails, by referenceId, a load would leave to the platform
 * as nobody they name goes in: the target takes no insert of contacts from the
 * user of the load, or has none. `tiesToSend` leaves them out as the load
 * comes to them, where its plan counted them to insert.
 *
 * @param rows - The records as the load would send them, by object, and those it links.
 */
export function relationsTiedToNobody(...rows: RowsOfALoad): ReadonlySet<string> {
  const [records, reused] = rows;
  const inTheTarget = namedInTheTarget(...rows);
  return new Set(
    (records.get(EMAIL_RELATION) ?? [])
      .filter(
        ({ referenceId, fields }) => !reused.has(referenceId) && !inTheTarget(fields[TIED_TO]),
      )
      .map(({ referenceId }) => referenceId),
  );
}

/**
 * The relations of emails, by referenceId, a load would leave out as the email
 * it inserts goes in without their address: the rules emptied it, or the target
 * lets the load write none. One that gives no address goes by that of whom it
 * names. Of an email or somebody the target holds already, the load asks it.
 *
 * One tied to nobody that goes in is told apart: see {@link relationsTiedToNobody}.
 *
 * @param rows - The records as the load would send them, by object, and those it links.
 */
export function relationsLeftWithoutAddress(...rows: RowsOfALoad): ReadonlySet<string> {
  const [records, reused] = rows;
  const inTheTarget = namedInTheTarget(...rows);
  const sent = (...objects: string[]): Map<string, Record<string, unknown>> =>
    new Map(
      objects
        .flatMap((name) => records.get(name) ?? [])
        .filter(({ referenceId }) => !reused.has(referenceId))
        .map(({ referenceId, fields }) => [referenceId, fields]),
    );
  const emails = sent(EMAIL_MESSAGE);
  const people = sent('Contact', 'Lead');
  const left = new Set<string>();
  for (const [referenceId, fields] of sent(EMAIL_RELATION)) {
    const email = emails.get(String(fields['EmailMessageId']));
    const named = people.get(String(fields[TIED_TO]));
    const gives = holds(fields[RELATION_ADDRESS]);
    if (email === undefined || (!gives && named === undefined)) continue;
    if (!inTheTarget(fields[TIED_TO])) continue;
    const address = gives ? fields[RELATION_ADDRESS] : named?.['Email'];
    if (goesInWithoutItsAddress({ ...fields, [RELATION_ADDRESS]: address }, email)) {
      left.add(referenceId);
    }
  }
  return left;
}

/**
 * Whether a record is a relation tied to somebody whose type the dataset does
 * not carry, noted as left out when it is. The target takes none without which
 * address of the email it is of, and a type given to all of them alike would
 * make a sender of whoever the email went to.
 */
export function leaveOutUntypedRelation(
  objectApiName: string,
  { referenceId, fields }: DatasetRecord,
  leftToThePlatform: LeftOut,
): boolean {
  if (objectApiName !== EMAIL_RELATION) return false;
  if (!holds(fields[TIED_TO]) || holds(fields['RelationType'])) return false;
  leftToThePlatform.leaveOutAs(EMAIL_RELATION, referenceId, emailRelationUntied('type'));
  return true;
}

/**
 * The rows of an object a load sends: of the relations of emails, those whose
 * contact or lead the load has in the target. A relation goes in with whom it
 * names or not at all, so one whose contact was refused waits for no second
 * pass: it is noted as left to the platform. So is one of an address its email
 * goes in without, when that email still waits for the task it names.
 *
 * @param waiting - The emails that wait for their task.
 */
export function tiesToSend<T extends DatasetRecord>(
  objectApiName: string,
  rows: readonly T[],
  inTarget: ReadonlyMap<string, string>,
  leftToThePlatform: LeftOut,
  waiting: readonly DatasetRecord[] = [],
): T[] {
  if (objectApiName !== EMAIL_RELATION) return [...rows];
  const emails = new Map(waiting.map(({ referenceId, fields }) => [referenceId, fields]));
  return rows.filter(({ referenceId, fields }) => {
    const held = inTarget.has(String(fields[TIED_TO]));
    if (held && hasTheListOf(fields, emails.get(String(fields['EmailMessageId'])))) return true;
    const why = emailRelationUntied(held ? 'address' : 'target');
    leftToThePlatform.leaveOutAs(EMAIL_RELATION, referenceId, why);
    return false;
  });
}

/**
 * Have the relations of emails go as they were settled with the target
 * (`settleEmailRelations`): each with the address the email there holds, in
 * the form it holds it; those whose address it does not hold noted as left
 * out, and out of `rows`.
 *
 * @param settled - The rows as settled, in the order of `rows`.
 */
export function takeAsSettled(
  objectApiName: string,
  rows: DatasetRecord[],
  settled: ReadonlyArray<Readonly<Record<string, unknown>>>,
  untied: ReadonlyMap<number, LeftToThePlatform>,
  leftToThePlatform: LeftOut,
): void {
  if (objectApiName !== EMAIL_RELATION) return;
  const kept = rows.filter(({ referenceId, fields }, index) => {
    const address = settled[index]?.[RELATION_ADDRESS];
    if (address !== undefined) fields[RELATION_ADDRESS] = address;
    const why = untied.get(index);
    if (why) leftToThePlatform.leaveOutAs(EMAIL_RELATION, referenceId, why);
    return why === undefined;
  });
  rows.length = 0;
  for (const row of kept) rows.push(row);
}
