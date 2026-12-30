import type {
  SeedAiFallback,
  SeedLimitCost,
  SeedObjectResult,
  SeedObjectSkipped,
} from '@sandforge/shared';
import {
  addWrittenWithoutFields,
  fieldsLeftOutNote,
  type WrittenWithoutFields,
} from '../../core/common/refusedFields.js';
import {
  addDrawnForms,
  drawnFormsNote,
  type DrawnFormsOutcome,
  type SentAgain,
} from './sendRefusedRowsAgain.js';
import type { SeedPlatformRoles } from './seedPlatformRoles.js';
import {
  pointsReplaced,
  templateContactPointsNote,
  type ContactPointsWords,
  type TemplateContactPoint,
} from './templateContactPoints.js';

/**
 * What became of one entry of a template: an object given twice has two, each
 * written with its own rules and count.
 */
export interface SeedEntryOutcome {
  /** The ids of the records it created. */
  created: readonly string[];
  /** Why a record of it was refused or not written, one for each. */
  refused: readonly string[];
  /** Why it was skipped, why refused rows could not go again, why its insert stopped. */
  why: readonly string[];
  /** Skipped before anything was sent for it: the line of `why` that says it, and its records. */
  skipped?: SeedObjectSkipped;
  /** How its records were made and sent, which refused none of them. */
  notes: readonly string[];
  /** What was sent again, without a field or under another form. */
  sent?: Pick<SentAgain, 'written' | 'forms'>;
  aiFallback?: SeedAiFallback;
  replaced?: readonly TemplateContactPoint[];
  /** Skipped, and the template says its org may not take it. */
  optional?: true;
}

/** What became of an object so far, all its entries together. */
export interface SeedObjectOutcome {
  created: readonly string[];
  /** Its refusals and the reasons beside them, entry by entry; a reason two entries share is given once. */
  errors: readonly string[];
  refused: number;
  notes: readonly string[];
  written?: WrittenWithoutFields;
  forms?: DrawnFormsOutcome[];
  aiFallback?: SeedAiFallback;
  replaced: readonly TemplateContactPoint[];
  optional: boolean;
  /** Its entries skipped, together when one line says why. */
  skipped: readonly SeedObjectSkipped[];
}

const unsaid = (said: readonly string[], more: readonly string[]): string[] =>
  more.filter((line) => !said.includes(line));

/** Add to what became of an object what became of one more entry of it. */
export function withSeedEntry(
  before: SeedObjectOutcome | undefined,
  entry: SeedEntryOutcome,
): SeedObjectOutcome {
  const written = entry.sent?.written
    ? addWrittenWithoutFields(before?.written, entry.sent.written)
    : before?.written;
  const forms = addDrawnForms(before?.forms, entry.sent?.forms);
  const aiFallback = entry.aiFallback
    ? withAiFallback(before?.aiFallback, entry.aiFallback)
    : before?.aiFallback;
  return {
    created: before ? [...before.created, ...entry.created] : entry.created,
    errors: [
      ...(before?.errors ?? []),
      ...entry.refused,
      ...unsaid(before?.errors ?? [], entry.why),
    ],
    refused: (before?.refused ?? 0) + entry.refused.length,
    notes: [...(before?.notes ?? []), ...unsaid(before?.notes ?? [], entry.notes)],
    ...(written ? { written } : {}),
    ...(forms ? { forms } : {}),
    ...(aiFallback ? { aiFallback } : {}),
    replaced: (entry.replaced ?? []).reduce<readonly TemplateContactPoint[]>(
      pointsReplaced,
      before?.replaced ?? [],
    ),
    optional: entry.optional === true && before?.optional !== false,
    skipped: withSkipped(before?.skipped ?? [], entry.skipped),
  };
}

/** What an object skipped, one entry more: counted with those the same line says. */
function withSkipped(
  before: readonly SeedObjectSkipped[],
  more: SeedObjectSkipped | undefined,
): readonly SeedObjectSkipped[] {
  if (!more) return before;
  return before.some(({ reason }) => reason === more.reason)
    ? before.map((entry) =>
        entry.reason === more.reason ? { ...entry, records: entry.records + more.records } : entry,
      )
    : [...before, more];
}

/** What a run holds of an object beside its entries: what each of them adds to. */
export interface SeedObjectAccount {
  /** The records linked to those the platform wrote, counted apart. */
  platform: ReturnType<SeedPlatformRoles['resultOf']>;
  /** What the limits its calls met cost it, every insert of it included. */
  limit?: { notes: readonly string[]; cost?: SeedLimitCost };
  /** Whether what the result gives in figures is left out of its notes. */
  drawsFigures: boolean;
  contactPointsWords?: ContactPointsWords;
}

/**
 * An object's result: one, however many entries of the template write it.
 *
 * How it was written is no error: among the errors, a seed that wrote every
 * record had one, which an agent counting them saw.
 */
export function seedObjectResultOf(
  objectApiName: string,
  outcome: SeedObjectOutcome,
  { platform, limit, drawsFigures, contactPointsWords }: SeedObjectAccount,
): SeedObjectResult {
  const forms = drawsFigures ? '' : drawnFormsNote(outcome.forms);
  const replaced = drawsFigures
    ? undefined
    : templateContactPointsNote([...outcome.replaced], contactPointsWords);
  const notes = [
    ...outcome.notes,
    ...(outcome.written ? [fieldsLeftOutNote(outcome.written)] : []),
    ...(forms ? [forms] : []),
    ...(replaced !== undefined ? [replaced] : []),
    ...platform.notes,
    ...(limit && !(drawsFigures && limit.cost) ? limit.notes : []),
  ];
  return {
    objectApiName,
    recordsCreated: outcome.created.length,
    recordsFailed: outcome.refused,
    createdIds: [...outcome.created],
    errors: [...outcome.errors],
    ...(notes.length > 0 ? { notes } : {}),
    ...(outcome.aiFallback ? { aiFallback: outcome.aiFallback } : {}),
    ...(outcome.forms?.length ? { contactPointForms: outcome.forms } : {}),
    ...(outcome.replaced.length > 0 ? { contactPointsReplaced: [...outcome.replaced] } : {}),
    ...(outcome.optional ? { optional: true } : {}),
    ...(outcome.skipped.length > 0 ? { skipped: [...outcome.skipped] } : {}),
    ...(limit?.cost ? { limitCost: limit.cost } : {}),
    ...(platform.writtenByThePlatform
      ? { writtenByThePlatform: platform.writtenByThePlatform }
      : {}),
  };
}

/**
 * What the AI could not write of an object, its slices and entries taken
 * together: the fields of each, once and in the order met, and no answer only
 * while none of them got one.
 */
export function withAiFallback(
  before: SeedAiFallback | undefined,
  more: SeedAiFallback,
): SeedAiFallback {
  if (!before) return more;
  return {
    fields: [...new Set([...before.fields, ...more.fields])],
    reason:
      before.reason === 'no-answer' && more.reason === 'no-answer' ? 'no-answer' : 'short-answer',
  };
}

/**
 * Whether an entry wrote nothing and was refused nothing, for a reason other
 * than an object the org may not have. Counting refusals alone called a run a
 * success whose relation found no parent and wrote no child; an entry skipped
 * beside one of the same object that wrote its records is left out as much.
 */
export function leftUnwritten(entry: SeedEntryOutcome): boolean {
  return (
    !entry.optional &&
    entry.created.length === 0 &&
    entry.refused.length === 0 &&
    entry.why.length > 0
  );
}
