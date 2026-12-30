/**
 * A seeded row the target refused on fields it named, written again without
 * them.
 *
 * Seed fills a contact's phone with a number from the ranges kept for
 * fiction, which nobody holds; a target with a phone format rule of its own
 * refuses it. Run into a client sandbox whose rule wants `+xx(0)xxxxxxxxxx`,
 * a seed of ten contacts wrote none: every row was refused on `Phone`, which
 * the rule named (`FIELD_CUSTOM_VALIDATION_EXCEPTION`). Forge, Frozen and Sync
 * have sent such a row again without the fields a validation rule, a
 * restricted picklist or a lookup filter named since they first met one; Seed
 * now does too, on the same rules (`refusedFields`), and says which fields, for
 * how many rows and in the rule's words (`fieldsLeftOutNote`).
 *
 * Never without a field the run settled: the lookup a relation filled, a
 * reference rule's, the record type the run chose — written without it, the
 * row would stand alone or as another kind of record. The target names one
 * refusal at a time, so a row goes again for each in turn, each time without
 * the fields its last refusal named, each kind of refusal counted apart
 * (`valuesInTurn.ts`); a row refused again keeps the target's last word on it.
 * One then refused for want of a picklist it went without, which the target
 * requires, goes once more with the first value its record type takes there
 * (`requiredLists.ts`), and the result names it.
 *
 * Before an address or a number the seed drew goes, a validation rule
 * refusing it has the row sent again with its next form, as unreachable
 * (`contactPointForms`): an address under `.test`, a number in up to three
 * other layouts of the same fictional one. Run into that client sandbox
 * again, the seeded contacts went in without their phone, which the rule took
 * as `+33 (0)6 39 98 …`. A form tried counts for none of these: the row goes
 * without the field once every form is refused. A rule that shows its error at
 * the top of the page names no field: the row goes again so on those its
 * formula reads (`refusingRules.ts`).
 */

import type { ForgeContactPointRefusal } from '@sandforge/shared';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import {
  addWrittenWithoutFields,
  refusedFields,
  without,
  type FieldToLeaveOut,
  type WrittenWithoutFields,
} from '../../core/common/refusedFields.js';
import { kindSpent } from '../../core/common/valuesInTurn.js';
import {
  drawnContactPointOf,
  formsOutcome,
  type FormsTried,
  type UnreachableField,
} from '../forge/stages/contactPointForms.js';
import {
  RefusingRules,
  goesAgainWith,
  readByItsWordsNote,
  saidAfter,
  type RefusedRow,
} from '../forge/stages/refusingRules.js';
import { asLastLeft, givenIn, isGiven, type RequiredLists } from '../forge/stages/requiredLists.js';
import type { InsertResult, InsertedRow } from './SeedOrchestrator.js';

/** Of one field, the rows written under another form of what the seed drew, and without it. */
export type DrawnFormsOutcome = Omit<ForgeContactPointRefusal, 'objectApiName'>;

/** What sending the refused rows again came to. */
export interface SentAgain {
  /**
   * The insert's answer for every record, the rows sent again counted as they
   * last came back. Its `rows` keep the order of the records first sent, a
   * row sent again at its first place: what a relation by key reads a row's
   * id from, its key that of the record at that place.
   */
  result: InsertResult;
  /**
   * The rows written once sent again, and the fields they went without: what
   * `fieldsLeftOutNote` says in the object's result.
   */
  written?: WrittenWithoutFields;
  /**
   * Per field, the rows a validation rule refused on an address or a number
   * the seed drew, written under another form or without the field. Absent
   * when the target refused none.
   */
  forms?: DrawnFormsOutcome[];
  /** Why refused rows could not be sent again, when sending them failed outright. */
  unsent: string[];
  /** What the inserts said of how they sent the records (`InsertResult.notes`), each once. */
  notes?: string[];
}

/** Add to what the slices of an object wrote what one more wrote. */
export function keepWhatASliceWrote(kept: SentAgain, sent: SentAgain): void {
  for (const id of sent.result.successIds) kept.result.successIds.push(id);
  for (const error of sent.result.errors) kept.result.errors.push(error);
  if (sent.written) kept.written = addWrittenWithoutFields(kept.written, sent.written);
  kept.forms = addDrawnForms(kept.forms, sent.forms);
  kept.unsent.push(...sent.unsent);
  if (sent.result.stoppedBecause !== undefined) {
    kept.result.stoppedBecause = sent.result.stoppedBecause;
  }
  // What an insert said of how it sent the records, once however many slices said it.
  for (const note of sent.notes ?? []) {
    if (!(kept.notes ?? []).includes(note)) kept.notes = [...(kept.notes ?? []), note];
  }
}

/** What tells a row refused on no field it names what to try: see `refusingRules.ts`. */
export interface SeedRefusals {
  readonly objectApiName: string;
  /** The validation rules of the target, read when a refusal needs them. */
  readonly rules: RefusingRules;
  /** The fields the org requires of a record, in lower case, read for such a refusal alone. */
  readonly required?: () => Promise<ReadonlySet<string>>;
  /** What the record types of the target take of its required lists, asked for a refusal alone. */
  readonly lists?: RequiredLists;
}

/**
 * Send again, without the fields the target named, the rows it refused for a
 * validation rule, a restricted picklist or an email address it does not take.
 *
 * @param send - The insert, given the rows to write; it answers per row.
 * @param records - The rows of the first insert, in the order sent.
 * @param first - What the first insert answered. Without an answer per row —
 *   the Bulk API's paths give none — nothing is sent again.
 * @param keep - The fields no row goes without: what the run settled.
 * @param stopped - Whether the run's cancel came: nothing is sent again after it.
 * @param refusals - The object and the rules of the target its rows were refused by.
 */
export async function sendRefusedRowsAgain(
  send: (rows: Record<string, unknown>[]) => Promise<InsertResult>,
  records: readonly Record<string, unknown>[],
  first: InsertResult,
  keep: ReadonlySet<string>,
  stopped: () => boolean = () => false,
  refusals: SeedRefusals = { objectApiName: '', rules: new RefusingRules() },
): Promise<SentAgain> {
  const answered = first.rows;
  if (!answered || answered.length !== records.length || first.stopped) {
    return { result: first, unsent: [] };
  }
  const rows: InsertedRow[] = [...answered];
  const current = [...records];
  /** Per row, the fields each time sent again went without. */
  const leftOut = records.map((): FieldToLeaveOut[][] => []);
  /** Per row, the other forms of what the seed drew sent. */
  const formsTried = records.map((): FormsTried => new Map());
  let required: ReadonlySet<string> | undefined;
  /** What a field of a row holds that the seed drew unreachable, as the row was first sent. */
  const drawnIn =
    (index: number) =>
    (field: string): UnreachableField | undefined => {
      const point = drawnContactPointOf(records[index][field]);
      return point && required?.has(field.toLowerCase()) ? { ...point, required: true } : point;
    };
  /** A refused row as what it goes again with is decided on. */
  const asRefused = (row: InsertedRow, index: number): RefusedRow => ({
    objectApiName: refusals.objectApiName,
    details: row.errorDetails,
    payload: current[index],
    fieldOf: drawnIn(index),
    keep: (field) => keep.has(field),
  });
  const unsent: string[] = [];
  const notes = new Set<string>();
  /** The rows left failed whose error says what was tried of them. */
  const said = new Set<number>();
  let cancelled = false;
  let stoppedBecause: string | undefined;

  while (!stopped()) {
    const at: number[] = [];
    const again: Record<string, unknown>[] = [];
    const named: FieldToLeaveOut[][] = [];
    const formed: string[][] = [];
    const refused = rows.flatMap((row, index) => (row.id ? [] : [asRefused(row, index)]));
    if ((await refusals.rules.load(refused)) && !required) {
      required = (await refusals.required?.()) ?? new Set();
    }
    /** What a row goes again with, refused for want of a value a list refused. */
    const wanted = (row: InsertedRow, index: number) => ({
      details: row.errorDetails,
      payload: current[index],
      left: leftOut[index].flat(),
    });
    await refusals.lists?.load(
      refusals.objectApiName,
      rows.flatMap((row, index) => (row.id ? [] : [wanted(row, index)])),
    );
    rows.forEach((row, index) => {
      if (row.id) return;
      const given = refusals.lists?.inTheirPlace(
        refusals.objectApiName,
        wanted(row, index),
        (field) => records[index][field],
      );
      if (given) {
        at.push(index);
        again.push({ ...current[index], ...givenIn(given) });
        named.push(given);
        formed.push(given.map(({ field }) => field));
        return;
      }
      const tries = { tried: formsTried[index], rules: refusals.rules };
      const step = goesAgainWith(asRefused(row, index), {
        named: (details) => {
          const fields = refusedFields(details, current[index], undefined);
          const stays = (field: string): boolean =>
            keep.has(field) || isGiven(leftOut[index].flat(), field);
          return fields?.some(({ field }) => stays(field)) ? undefined : fields;
        },
        ...tries,
      });
      if (!step) {
        const note = readByItsWordsNote(asRefused(row, index), tries);
        if (note !== undefined && !said.has(index)) {
          said.add(index);
          rows[index] = { ...row, error: saidAfter([row.error ?? ''], note)[0] };
        }
        return;
      }
      // What the seed drew goes as long as it has a form left.
      const others = (left: readonly FieldToLeaveOut[]): FieldToLeaveOut[] =>
        left.filter(({ field }) => drawnIn(index)(field) === undefined);
      if (kindSpent(others(step.leftOut), leftOut[index].map(others))) return;
      at.push(index);
      again.push({ ...without(current[index], step.leftOut), ...step.forms });
      named.push(step.leftOut);
      formed.push(Object.keys(step.forms));
    });
    if (at.length === 0) break;

    let second: InsertResult;
    try {
      second = await send(again);
    } catch (err: unknown) {
      // The rows stay refused as they were; those written before stay written.
      const inAnotherForm = formed.flat();
      const fields = [
        ...new Set([...named.flat().map(({ field }) => field), ...inAnotherForm]),
      ].sort();
      const them = fields.length === 1 ? 'it' : 'them';
      unsent.push(
        `${at.length} record(s) refused on ${fields.join(', ')} could not be written again ` +
          `${inAnotherForm.length > 0 ? `with another form of ${them}, or without` : 'without'} ` +
          `${them}: ${extractErrorMessage(err)}`,
      );
      break;
    }
    for (const note of second.notes ?? []) notes.add(note);
    const back = answeredRows(second, again.length);
    back.forEach((row, position) => {
      const index = at[position];
      rows[index] = row;
      current[index] = again[position];
      leftOut[index].push(named[position]);
    });
    if (second.stopped) {
      cancelled = true;
      stoppedBecause = second.stoppedBecause;
      break;
    }
    // One the insert said nothing of would go again for the same refusal.
    if (back.length < at.length) break;
  }

  let written: WrittenWithoutFields | undefined;
  const forms = new Map<string, DrawnFormsOutcome>();
  rows.forEach((row, index) => {
    if (!row.id) return;
    const left = leftOut[index].flat();
    for (const { field, kind, how } of formsOutcome(formsTried[index], left, drawnIn(index))) {
      const known = forms.get(field) ?? { field, kind, otherForm: 0, withoutField: 0 };
      known[how] += 1;
      forms.set(field, known);
    }
    if (left.length === 0) return;
    written = addWrittenWithoutFields(written, {
      rows: 1,
      fields: asLastLeft(left).map((field) => ({ ...field, rows: 1 })),
    });
  });
  return {
    result: {
      successIds: rows.flatMap((row) => (row.id ? [row.id] : [])),
      errors: rows.flatMap((row) => (row.id ? [] : [row.error ?? 'Unknown insert error'])),
      rows,
      ...(cancelled ? { stopped: true } : {}),
      ...(stoppedBecause !== undefined ? { stoppedBecause } : {}),
    },
    ...(written ? { written } : {}),
    ...(forms.size > 0 ? { forms: [...forms.values()] } : {}),
    unsent,
    ...(notes.size > 0 ? { notes: [...notes] } : {}),
  };
}

/**
 * `from` added to `into`, which is changed in place — or made, when there is
 * none: a field counted in both is counted once, with the rows of both.
 */
export function addDrawnForms(
  into: DrawnFormsOutcome[] | undefined,
  from: readonly DrawnFormsOutcome[] | undefined,
): DrawnFormsOutcome[] | undefined {
  if (!from || from.length === 0) return into;
  const sum = into ?? [];
  for (const entry of from) {
    const known = sum.find((f) => f.field === entry.field);
    if (known) {
      known.otherForm += entry.otherForm;
      known.withoutField += entry.withoutField;
    } else {
      sum.push({ ...entry });
    }
  }
  return sum;
}

/**
 * What an object's result says of its rows a validation rule refused on an
 * address or a number the seed drew: field by field, how many went in under
 * another form of it, as unreachable, and how many without the field. Empty
 * when there were none.
 */
export function drawnFormsNote(forms: readonly DrawnFormsOutcome[] | undefined): string {
  if (!forms || forms.length === 0) return '';
  const said = forms.map(({ field, kind, otherForm, withoutField }) => {
    const other =
      kind === 'email' ? 'under .test' : 'in another layout of the same fictional number';
    return `${field}: ${otherForm} written ${other}, ${withoutField} without it`;
  });
  return (
    'The target refused the first form of an address or a phone ' +
    `number the seed drew, which reaches no one — ${said.join('; ')}.`
  );
}

/**
 * The insert's answer per row sent, in order. One that gives none, or not one
 * per row, is read off its lists: the ids first, then the errors — what was
 * written is counted and can be taken back, though which row each id was is
 * not known, and each is marked `unmatched` so that no row's key is given an
 * id that may be another's. One row sent again alone is its own answer. A row
 * a cancel kept from being sent is answered as not written.
 */
function answeredRows(result: InsertResult, sent: number): InsertedRow[] {
  if (result.rows && (result.rows.length === sent || result.stopped)) {
    return result.rows.slice(0, sent);
  }
  const fromLists: InsertedRow[] = [
    ...result.successIds.map((id) => ({ id })),
    ...result.errors.map((error) => ({ error })),
  ];
  const told =
    sent === 1 ? fromLists : fromLists.map((row) => ({ ...row, unmatched: true as const }));
  return told.slice(0, sent);
}
