/**
 * The records of a run that did not go in, and the rows that cannot go in
 * without one of them.
 *
 * A parent refused whole takes its object's children with it. When the target
 * refused some of the parents only, their children were sent without their
 * lookup, and refused `REQUIRED_FIELD_MISSING`: run for real, three prices of
 * one refused product blamed an empty `Product2Id`, and nothing named the
 * product. Such a row is held back before it is sent, and says which record it
 * waits for and what the target refused that one with.
 */
import { PRICEBOOK_ENTRY_PRODUCT_FIELD, isRequiredLookup } from '@sandforge/shared';

import type { FieldInfo } from '../ForgeExecutor.js';
import { ParentsBroughtAlong } from './ParentsBroughtAlong.js';
import type { PendingFkUpdate } from './BatchWriter.js';
import { REFUSED_EARLIER } from './refusedEarlier.js';

/** The reasons kept: past them, a row held back names its parent's object alone. */
const REASONS_KEPT = 10_000;
/** The records not written a sample names. */
const NAMED_IN_A_SAMPLE = 3;

/**
 * Why a line says the contacts of person accounts a clone could not link were
 * not sent, by what became of their account.
 */
export const PERSON_CONTACT_NOT_SENT = {
  accountNotWritten:
    "not sent: a person account's contact goes in with its account, which this run did not write",
  contactNotFound:
    "not sent: a person account's contact goes in with its account, and the one the platform wrote was not found",
} as const;

type Row = Readonly<Record<string, unknown>>;

/** Why a row is held back, as this module reads and completes it. */
interface Held {
  field: string;
  parentObject: string;
  reason?: string;
  notInTarget?: true;
  recordType?: unknown;
  /** Set on a parent read for rows of which none goes in: see `parentsForNobody`. */
  forNobody?: true;
  /** The record not written the row needs, and why: `Product2 01t…: <the target's words>`. */
  parentRefused?: string;
}

/** The id of a row, or of what its lookup names. */
function idIn(row: Row | undefined, field = 'Id'): string | undefined {
  const id = row?.[field];
  return typeof id === 'string' && id !== '' ? id : undefined;
}

/** The records of a run the target does not hold for it, by their id in the source. */
export class RecordsNotWritten {
  /** What kept each out, when it is known. */
  private readonly why = new Map<string, string | undefined>();
  private reasons = 0;
  /** The parents brought along for the rows, told of each row that went in or did not. */
  readonly brought = new ParentsBroughtAlong();
  /**
   * The parents left out of the write, none of the rows they were read for
   * going in: no row is held back for one, each having its own reason.
   */
  readonly forNobody = new Set<string>();

  /**
   * @param reasonsOnly - Keep no record without a reason: a clone of the whole
   *   org, which looks the parents of its rows up in the source, reads why here.
   * @param leftEarlier - Whether an earlier part of a run taken up read a record
   *   of an object and did not write it.
   */
  constructor(
    private readonly reasonsOnly: boolean,
    private readonly leftEarlier: (objectApiName: string, sourceId: string) => boolean = () =>
      false,
  ) {}

  /** Note a record that did not go in, and why when it is known. */
  noteOne(sourceId: string, why?: string): void {
    const kept = this.reasons < REASONS_KEPT ? why : undefined;
    if (kept !== undefined) this.reasons++;
    if (kept !== undefined || !this.reasonsOnly) this.why.set(sourceId, kept);
  }

  /**
   * Note a record that goes in with another alone, which did not go in: for
   * what kept that one out, when it is known, and for `otherwise` when not.
   *
   * @param other - The record it goes in with; undefined when that one went in.
   */
  noteWith(
    sourceId: string,
    other: { objectApiName: string; id: unknown } | undefined,
    otherwise: string,
  ): void {
    const { objectApiName = '', id } = other ?? {};
    const why = typeof id === 'string' ? this.whyOf(objectApiName, id) : undefined;
    this.noteOne(
      sourceId,
      why === undefined ? otherwise : `${objectApiName} ${String(id)}: ${why}`,
    );
  }

  /** Note rows the run was told not to write, or leaves with their object. */
  note(rows: Iterable<Row>): void {
    for (const row of rows) {
      const id = idIn(row);
      this.brought.saw(row, false);
      if (id !== undefined) this.noteOne(id);
    }
  }

  /**
   * Note the rows of a write the run has no record of in the target.
   *
   * @param refused - What the target last refused a row with, by source id.
   */
  noteWrite(
    rounds: ReadonlyArray<{ readonly cleaned: ReadonlyArray<{ readonly source: Row }> }>,
    remapper: { get(sourceId: string): string | undefined },
    refused: ReadonlyMap<string, string> | undefined,
  ): void {
    for (const { source } of rounds.flatMap((round) => round.cleaned)) {
      const id = idIn(source);
      const inTarget = id !== undefined && remapper.get(id) !== undefined;
      this.brought.saw(source, inTarget);
      if (id !== undefined && !inTarget) this.noteOne(id, refused?.get(id));
    }
  }

  has(objectApiName: string, sourceId: string): boolean {
    return this.why.has(sourceId) || this.leftEarlier(objectApiName, sourceId);
  }

  /** What kept a record out, when it is known. */
  private whyOf(objectApiName: string | undefined, sourceId: string): string | undefined {
    const why = this.why.get(sourceId);
    if (why !== undefined || this.why.has(sourceId)) return why;
    const earlier = objectApiName !== undefined && this.leftEarlier(objectApiName, sourceId);
    return earlier ? REFUSED_EARLIER : undefined;
  }

  /**
   * What the second pass says of a lookup it leaves empty, when it knows why
   * the record the lookup names did not go in: the record, and what kept it
   * out, as a row held back for it says them. It said "Cycle FK 'ContactId'
   * could not be resolved" of the case of a refused contact, and left whoever
   * read it to look for the refusal. Nothing when no reason is known.
   *
   * @param parentObject - The object of the record named, when the run can tell it.
   */
  leftEmptyAt(
    { fieldName, sourceRefId }: Pick<PendingFkUpdate, 'fieldName' | 'sourceRefId'>,
    parentObject: string | undefined,
  ): string[] | undefined {
    const why = this.whyOf(parentObject, sourceRefId);
    if (why === undefined) return undefined;
    return [
      `Lookup '${fieldName}' left empty: the ${parentObject ?? 'record'} it points at ` +
        `(source ${sourceRefId}) was not written by this run.`,
      `${parentObject === undefined ? '' : `${parentObject} `}${sourceRefId}: ${why}`,
    ];
  }

  /**
   * `held` — rows of `rows` about to be held back, by index —, each naming the
   * record it needs and why that one did not go in, where it is known. They
   * are noted in turn, for what hangs from them.
   */
  explain<H extends Held>(
    rows: readonly Row[],
    held: ReadonlyMap<number, H>,
  ): Map<number, H & Pick<Held, 'parentRefused'>> {
    const explained = new Map<number, H & Pick<Held, 'parentRefused'>>();
    for (const [index, entry] of held) {
      // One held back for another reason than a record of the run says its own.
      const itsOwn = entry.reason ?? entry.notInTarget ?? entry.recordType;
      const parent = itsOwn === undefined ? idIn(rows[index], entry.field) : undefined;
      const why = parent === undefined ? undefined : this.whyOf(entry.parentObject, parent);
      const parentRefused =
        why === undefined ? undefined : `${entry.parentObject} ${parent}: ${why}`;
      explained.set(index, parentRefused === undefined ? entry : { ...entry, parentRefused });
      const id = idIn(rows[index]);
      if (id === undefined) continue;
      if (entry.forNobody) {
        this.forNobody.add(id);
        continue;
      }
      this.brought.saw(rows[index], false);
      this.noteOne(id, parentRefused);
    }
    return explained;
  }
}

/**
 * The rows, by index, that need a record the run did not write: a lookup they
 * may not leave empty in the target names one that was refused or held back.
 * Sent without it, each would be refused.
 *
 * Where that is not sure, the row goes as it did. An upsert may find the row in
 * the target already, and an update leaves the lookup as it is there. And a
 * line whose price was refused goes when its product is in the target: the
 * platform takes its price from the product, when it holds one.
 */
export function rowsThatNeedOne(input: {
  objectApiName: string;
  /** The object's fields in the source. */
  fieldInfos: readonly FieldInfo[];
  /** The object's fields in the target, when they could be read. */
  targetFields: readonly FieldInfo[] | undefined;
  rows: readonly Row[];
  notWritten: Pick<RecordsNotWritten, 'has'>;
  /** The objects more than half of whose rows failed: every row that names one of them is judged. */
  failedInPart: ReadonlySet<string>;
  inTarget: (sourceId: string) => boolean;
  /** Whether the insert sends a lookup under its own name. */
  carried: (field: string) => boolean;
  /** Whether the rows may be written over records the target holds. */
  upserts: boolean;
}): Map<number, { field: string; parentObject: string }> {
  const { objectApiName, notWritten, inTarget } = input;
  const inTheTarget = new Map(input.targetFields?.map((field) => [field.name, field]));
  const lookups = input.fieldInfos.flatMap(
    ({ name: field, isReference, referenceTo, nillable }) => {
      const [parent, ...others] = referenceTo ?? [];
      if (!isReference || !parent || others.length > 0 || parent === objectApiName) return [];
      const failed =
        input.failedInPart.has(parent) && isRequiredLookup(objectApiName, field, nillable);
      const mayBeEmpty = inTheTarget.get(field)?.nillable ?? nillable;
      const needed =
        !input.upserts &&
        input.carried(field) &&
        isRequiredLookup(objectApiName, field, mayBeEmpty);
      return failed || needed ? [{ field, parent, failed, ofAPrice: mayBeEmpty !== false }] : [];
    },
  );
  const held = new Map<number, { field: string; parentObject: string }>();
  if (lookups.length === 0) return held;
  input.rows.forEach((row, index) => {
    const product = idIn(row, PRICEBOOK_ENTRY_PRODUCT_FIELD);
    const priced = product !== undefined && inTarget(product);
    const lost = lookups.find(({ field, parent, failed, ofAPrice }) => {
      const id = idIn(row, field);
      if (id === undefined || inTarget(id)) return false;
      return failed || (notWritten.has(parent, id) && !(ofAPrice && priced));
    });
    if (lost) held.set(index, { field: lost.field, parentObject: lost.parent });
  });
  return held;
}

/** The lines of a sample that name the records its rows wait for: the first of them, each once. */
export function withParentRefused(
  lines: readonly string[] | undefined,
  parentRefused: string | undefined,
): readonly string[] | undefined {
  if (parentRefused === undefined || lines?.includes(parentRefused)) return lines;
  if (lines && lines.length >= NAMED_IN_A_SAMPLE) return lines;
  return [...(lines ?? []), parentRefused];
}
