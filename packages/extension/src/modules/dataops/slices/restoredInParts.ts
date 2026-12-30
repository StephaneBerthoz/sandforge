/**
 * Whether a masking set put back a few slices at a time is back whole.
 *
 * A restore reads again what it wrote, and of the slices an earlier one put
 * back it knew only that the org had taken them: the masking of a set restored
 * slice by slice was never lifted, whatever the org held, and every preview
 * went on asking about it. Once the last slice is back, the slices put back
 * before are read again, each record against its backup.
 *
 * A person account is masked twice, as a contact and as an account, and the
 * backup of the one masked second holds the masked values of what the two
 * share (`restoreOrder.ts`). Those fields are left out of the comparison of
 * that record when a slice of the first holds the person: its own backup says
 * what they were, and is compared too.
 *
 * A slice put back but for a value the org refused is back all the same: the
 * masking goes on counting for the field that held it, and for nothing else.
 */

import { encryptedViewWords, idsNamed, type DataOpsRollbackResponse } from '@sandforge/shared';

import { extractErrorMessage } from '../../../core/common/extractErrorMessage.js';
import { ACCOUNT } from '../../../core/common/platformRecords.js';
import { idKey } from '../../forge/sample/sampleRank.js';
import {
  contactFieldHeldIn,
  PERSON_ACCOUNT_FLAG,
  personAccountFieldOf,
} from '../personAccountMasking.js';
import { idLists, type OrgSession } from '../RecordRemoval.js';
import type { MaskedFieldsOf } from '../../sync/encryptedFields.js';
import type { MaskingLeft } from '../restoreKept.js';
import {
  heldAfterWrite,
  NotHeldTally,
  rowsToRestore,
  type NotReadBackAnswer,
} from '../restoreDiff.js';
import { rowToRestore } from '../restoreFields.js';
import { isPutBack, type BackupSet, type BackupSlice } from './backupSet.js';
import { maskedTwice, slicesToRestore, type SliceOfObject } from './restoreOrder.js';

type Row = Record<string, unknown>;

/** What reading a set again needs. */
export interface PartsReads {
  /** The rows a slice's backup holds of an object, a batch at a time. */
  batches(snapshotId: string, objectApiName: string): Promise<AsyncIterable<Row[]>>;
  /** The fields a slice goes back without, in lower case, told by the first row it holds. */
  leftOut(objectApiName: string, first: Row): Promise<ReadonlySet<string>>;
  /** The org the slices went back to. */
  org: Pick<OrgSession, 'query'>;
  /** The encrypted fields of an object its user reads masked, as the restore asks them. */
  readMasked?: MaskedFieldsOf;
  /** Told of the rows read again, as the slice holds them, and of the fields left out. */
  read(objectApiName: string, rows: readonly Row[], leftOut: ReadonlySet<string>): void;
  /** Whether the restore was asked to stop. */
  stopped(): boolean;
  log(line: string): void;
}

/** The records that still lack a value the org refused, by the field that held it, `Object.Field`. */
type RefusedBefore = Record<string, string[]>;

/** What the slices put back before hold now. */
export type RestoredInParts =
  | { proven: true; refused?: RefusedBefore }
  | {
      proven: false;
      refused?: RefusedBefore;
      /** The records the org holds otherwise, by object and field; none when the reading fell short. */
      otherwise: ReturnType<NotHeldTally['answer']>;
      /** Those holding an encrypted field its user reads masked: what it holds, nothing tells. */
      readMasked?: NotReadBackAnswer;
    };

/** On an account, the contact a person account is. */
const PERSON_CONTACT = 'PersonContactId';

/** How many people are looked for among the slices of the object masked first at a time. */
const PEOPLE_AT_ONCE = 200_000;

/**
 * Read again the slices of a masking set that a restore which ended well did
 * not write itself.
 *
 * @param written - The slices that restore wrote and proved.
 * @param peopleAtOnce - How many people's ids are held at a time.
 * @returns Nothing when there is nothing to add up: a set that masked nothing,
 *   one a slice of which is not back yet, or one that restore wrote whole.
 */
export async function restoredInParts(
  set: BackupSet,
  written: ReadonlyArray<{ slice?: BackupSlice }>,
  reads: PartsReads,
  peopleAtOnce = PEOPLE_AT_ONCE,
): Promise<RestoredInParts | undefined> {
  if (set.kind !== 'masking') return undefined;
  const all = slicesToRestore(set);
  const by = new Set(written.map(({ slice }) => slice?.index));
  const before = all.filter(({ slice }) => !by.has(slice.index) && slice.rows > 0);
  if (before.length === 0 || before.some(({ slice }) => !isPutBack(slice))) return undefined;
  try {
    const people = await peopleOf(set, all, reads);
    const lacking: RefusedBefore = {};
    const tally = await readAgain(all, before, people, reads, peopleAtOnce, lacking);
    if (tally !== undefined) {
      const refused = Object.keys(lacking).length > 0 ? { refused: lacking } : {};
      if (tally.allHeld()) return { proven: true, ...refused };
      const readMasked = tally.notReadBack();
      return {
        proven: false,
        otherwise: tally.answer(),
        ...(readMasked ? { readMasked } : {}),
        ...refused,
      };
    }
  } catch (err: unknown) {
    // The restore wrote all it had to: what it could not read proves nothing, and fails nothing.
    reads.log(
      `[WARN] Set ${set.setId}: the slices put back before were not read again — ` +
        extractErrorMessage(err),
    );
  }
  return { proven: false, otherwise: undefined };
}

/** The fields the org refused a value of in the slices an earlier restore put back, `Object.Field`. */
export function refusedBefore(parts: RestoredInParts | undefined): string[] {
  return Object.keys(parts?.refused ?? {});
}

/**
 * Rows of a slice as they are compared, those values left out that the org
 * refused of it: the records that still lack one are put in `lacking`, all of
 * them when they cannot be read.
 */
async function withoutTheRefused(
  { objectApiName, slice }: SliceOfObject,
  rows: Row[],
  org: PartsReads['org'],
  lacking: RefusedBefore,
): Promise<Row[]> {
  const fields = slice.restoredBut?.fields ?? [];
  for (const field of fields) {
    const held = rows.flatMap((row) => (field in row ? [{ Id: row.Id, [field]: row[field] }] : []));
    if (held.length === 0) continue;
    const { write } = await rowsToRestore(org, objectApiName, held);
    if (write.length === 0) continue;
    (lacking[`${objectApiName}.${field}`] ??= []).push(...write.map((row) => String(row.Id)));
  }
  if (fields.length === 0) return rows;
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([field]) => !fields.includes(field))),
  );
}

/**
 * What the org holds of the slices `before`; undefined when stopped, or when a
 * backup lost rows. Those it holds short of a value it refused are put in `lacking`.
 */
async function readAgain(
  all: readonly SliceOfObject[],
  before: readonly SliceOfObject[],
  people: People | undefined,
  reads: PartsReads,
  peopleAtOnce: number,
  lacking: RefusedBefore,
): Promise<NotHeldTally | undefined> {
  const tally = new NotHeldTally();
  /** The people compared without what the object masked first says of them. */
  let looked = new Set<string>();
  /** Those no slice of that object holds. */
  const unheld = new Set<string>();
  const look = async (): Promise<void> => {
    if (looked.size === 0 || !people) return;
    for await (const { rows } of rowsOf(slicesOf(all, people.first), reads)) {
      for (const row of rows) looked.delete(idKey(String(row.Id)));
    }
    for (const id of looked) unheld.add(id);
    looked = new Set();
  };
  for (const of of before) {
    const { objectApiName, slice } = of;
    const twice = people?.second === objectApiName ? people : undefined;
    let rowsRead = 0;
    for await (const { rows, leftOut } of rowsOf([of], reads)) {
      if (reads.stopped()) return undefined;
      rowsRead += rows.length;
      const persons = await twice?.among(rows);
      const compared = rows.map((row) => {
        const sent = rowToRestore(objectApiName, row, leftOut);
        const person = persons?.get(idKey(String(row.Id)));
        if (!twice || person === undefined) return sent;
        looked.add(person);
        return Object.fromEntries(Object.entries(sent).filter(([field]) => !twice.shared(field)));
      });
      reads.read(objectApiName, rows, leftOut);
      const taken = await withoutTheRefused(of, compared, reads.org, lacking);
      tally.add(
        objectApiName,
        await heldAfterWrite(reads.org, objectApiName, taken, reads.readMasked),
      );
      if (looked.size >= peopleAtOnce) await look();
    }
    // A file no longer all there proves nothing of the rows it lost.
    if (rowsRead !== slice.rows) return undefined;
  }
  await look();
  if (!people || unheld.size === 0) return tally;
  // A person the object masked first never held is told by its second backup alone.
  for await (const { of, rows, leftOut } of rowsOf(slicesOf(before, people.second), reads)) {
    if (reads.stopped()) return undefined;
    const persons = await people.among(rows);
    const alone = rows
      .filter((row) => unheld.has(persons.get(idKey(String(row.Id))) ?? ''))
      .map((row) => rowToRestore(people.second, row, leftOut));
    if (alone.length === 0) continue;
    const taken = await withoutTheRefused(of, alone, reads.org, lacking);
    tally.add(
      people.second,
      await heldAfterWrite(reads.org, people.second, taken, reads.readMasked),
    );
  }
  return tally;
}

/**
 * What is left of a masking once all of its backup is back, said with the
 * restore's result: names and counts, never a value. Nothing while slices are
 * still to be put back, or when the org's previews know of no such masking.
 *
 * @param latest - How many records had changed before they were masked, and hold what they held then.
 */
export function saidOfMasking(
  left: MaskingLeft | undefined,
  parts: RestoredInParts | undefined,
  onCommandLine: boolean,
  latest = 0,
): string | undefined {
  if (left === undefined) return undefined;
  const masking = `masking of ${left.inSlices ? 'set' : 'run'} ${left.of}`;
  if (left.fields.length === 0) {
    // One lifted before, of which a record was changed since, is lifted all the same.
    return parts?.proven === false
      ? undefined
      : `The ${masking} is lifted: every record it wrote over holds its first values again` +
          `${latest > 0 ? `, or, for ${latest} of them, those it held last before it was masked` : ''}, ` +
          'each read back. A rewind, an undo and a replay no longer ask about it.';
  }
  const asks = `the ${masking} still counts, and a rewind, an undo and a replay still ask about it`;
  const goOn =
    `${onCommandLine ? '--accept-unmask' : 'Ticking the box of its question'} lets a rewind, an ` +
    'undo or a replay go on';
  // A restore writes no field the org lets no one write: no other would put it back either.
  const unwritable = left.leftOut
    ? ` The org lets no one write ${left.leftOut.join(', ')} now: this restore left that as it ` +
      `is, and so would another. ${goOn}.`
    : '';
  const refused = left.refused ?? [];
  if (refused.length === left.fields.length && !left.unproven && parts?.proven !== false) {
    return (
      `Every other value of this backup is back: the ${masking} still counts, for ` +
      `${refused.join(', ')} of those records alone, and a rewind, an undo and a replay still ` +
      `ask about it. ${goOn}.${saidOfRefusedBefore(left, parts, onCommandLine)}`
    );
  }
  const whole = left.inSlices ? 'the whole set' : 'it all';
  const rewrite = onCommandLine
    ? `--restore ${left.of} --rewrite-all puts ${whole} back`
    : `a restore with Write every row of the backup back ticked puts ${whole} back`;
  if (left.unproven) {
    // Its message says what it could not read back, and of whom.
    const first = left.unproven.readMasked
      ? 'Once that user has View Encrypted Data'
      : 'Once the org can be read';
    return (
      `What it wrote could not all be read back, so ${asks}, for ${left.fields.join(', ')}. ` +
      `${first}, ${rewrite} and reads it again.${unwritable}`
    );
  }
  if (parts?.proven !== false) {
    return (
      `Every record of this backup is back, but ${asks}, for ${left.fields.join(', ')}.` +
      unwritable +
      saidOfRefusedBefore(left, parts, onCommandLine)
    );
  }
  const before = saidOfRefusedBefore(left, parts, onCommandLine);
  const { otherwise, readMasked } = parts;
  const why = [
    ...(otherwise
      ? [
          `${otherwise.total} record(s) of the slices put back before hold another value now: ` +
            countsOf(otherwise),
        ]
      : []),
    ...(readMasked
      ? [
          `${readMasked.total} record(s) of the slices put back before could not be read back, as ` +
            `${encryptedViewWords(readMasked.encryptedUnread, 'the user SandForge connects as')}: ` +
            countsOf(readMasked),
        ]
      : []),
  ];
  if (why.length === 0)
    why.push('what the slices put back before hold could not all be read again');
  const again = readMasked
    ? `Once that user has it, ${rewrite}`
    : `${rewrite.charAt(0).toUpperCase()}${rewrite.slice(1)}`;
  return `Every slice is back, but ${asks}: ${why.join('; ')}. ${again}.${unwritable}${before}`;
}

/**
 * Which records of the slices put back before lack a value, refused by the org
 * or of a field this user may not write, and what says why.
 */
function saidOfRefusedBefore(
  { of }: MaskingLeft,
  parts: RestoredInParts | undefined,
  onCommandLine: boolean,
): string {
  const lacking = Object.entries(parts?.refused ?? {});
  if (lacking.length === 0) return '';
  const named = lacking.map(([field, ids]) => `${field}: ${idsNamed(ids)}`).join('; ');
  const again = onCommandLine ? `--restore ${of}` : 'A restore of the whole set';
  return (
    ` Of the slices put back before, the org does not hold every value kept: ${named}. ` +
    `${again} tries them again, and gives the reason.`
  );
}

/** `Contact 3 (Email, Title), …`: names and counts, never a value. */
function countsOf({ objects }: NotReadBackAnswer): string {
  return objects.map((o) => `${o.objectApiName} ${o.count} (${o.fields.join(', ')})`).join(', ');
}

/** What the restore's answer says of it: lifted, or what still counts and why. */
export function maskingAnswerOf(
  left: MaskingLeft | undefined,
  parts: RestoredInParts | undefined,
): Pick<DataOpsRollbackResponse['payload'], 'maskingLifted' | 'maskingCounts'> {
  if (left === undefined) return {};
  const { fields, leftOut, refused, unproven } = left;
  if (fields.length === 0) return { maskingLifted: true };
  const before = parts?.proven === false ? parts : undefined;
  const readMasked = (unproven?.readMasked ?? before?.readMasked)?.objects.flatMap((o) =>
    o.fields.map((field) => `${o.objectApiName}.${field}`),
  );
  return {
    maskingLifted: false,
    maskingCounts: {
      fields,
      ...(leftOut ? { leftOut } : {}),
      ...(refused ? { refused } : {}),
      ...(before ? { slicesBefore: true as const } : {}),
      ...(unproven ? { unproven: true as const } : {}),
      ...(readMasked ? { readMasked } : {}),
    },
  };
}

/** The person accounts of a set that masked them twice, and what the two objects share. */
interface People {
  first: string;
  second: string;
  /** Of rows of the second object, those of a person: by their Id, the Id the first's rows go by. */
  among(rows: readonly Row[]): Promise<ReadonlyMap<string, string>>;
  /** Whether a field of the second object is one the first's backup says the value of. */
  shared(field: string): boolean;
}

/**
 * The people of a set, or undefined of an org without person accounts: the
 * backup of its accounts holds no flag of one, and the account no
 * `PersonContactId` to be asked for. The backups keep the masked fields
 * alone, so the org says which contact is which account.
 */
async function peopleOf(
  set: BackupSet,
  all: readonly SliceOfObject[],
  reads: PartsReads,
): Promise<People | undefined> {
  const twice = maskedTwice(set);
  if (!twice) return undefined;
  const first = twice.first.objectApiName;
  const second = twice.second.objectApiName;
  const ofAccounts = second.toLowerCase() === ACCOUNT.toLowerCase();
  const accounts = await fieldsOf(slicesOf(all, ofAccounts ? second : first), reads);
  if (!accounts.has(PERSON_ACCOUNT_FLAG.toLowerCase())) return undefined;
  const said = ofAccounts ? await fieldsOf(slicesOf(all, first), reads) : accounts;
  const [own, other] = ofAccounts ? ['Id', PERSON_CONTACT] : [PERSON_CONTACT, 'Id'];
  return {
    first,
    second,
    among: async (rows) => {
      const [ids] = idLists(
        rows.map((row) => String(row.Id)),
        rows.length,
      );
      const { records } = await reads.org.query(
        `SELECT Id, ${PERSON_CONTACT} FROM ${ACCOUNT} WHERE ${own} IN (${ids}) ` +
          `AND ${PERSON_ACCOUNT_FLAG} = true`,
      );
      return new Map(
        (records as Row[]).map((row) => [idKey(String(row[own])), idKey(String(row[other]))]),
      );
    },
    shared: (field) => {
      const held = ofAccounts ? contactFieldHeldIn(field) : personAccountFieldOf(field);
      return held !== undefined && said.has(held.toLowerCase());
    },
  };
}

/** The fields the backups of `slices` give back, in lower case, told by the first row they hold. */
async function fieldsOf(
  slices: readonly SliceOfObject[],
  reads: PartsReads,
): Promise<ReadonlySet<string>> {
  for await (const { rows, leftOut } of rowsOf(slices, reads)) {
    const fields = Object.keys(rows[0] ?? {}).map((field) => field.toLowerCase());
    return new Set(
      fields.filter((f) => f === PERSON_ACCOUNT_FLAG.toLowerCase() || !leftOut.has(f)),
    );
  }
  return new Set();
}

function slicesOf(slices: readonly SliceOfObject[], objectApiName: string): SliceOfObject[] {
  return slices.filter((of) => of.objectApiName === objectApiName);
}

/** The rows of `slices`, a batch at a time, with the fields they go back without. */
async function* rowsOf(
  slices: readonly SliceOfObject[],
  reads: PartsReads,
): AsyncGenerator<{ of: SliceOfObject; rows: Row[]; leftOut: ReadonlySet<string> }> {
  for (const of of slices) {
    const { objectApiName, slice } = of;
    let leftOut: ReadonlySet<string> | undefined;
    for await (const rows of await reads.batches(slice.snapshotId, objectApiName)) {
      if (rows[0] === undefined) continue;
      leftOut ??= await reads.leftOut(objectApiName, rows[0]);
      yield { of, rows, leftOut };
    }
  }
}
