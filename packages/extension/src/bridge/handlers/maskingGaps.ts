/**
 * What of a masking run its org would leave unmasked: asked before the run
 * writes, and of the run a resume would be before one is offered.
 */

import type { MaskingResumeObject } from '@sandforge/shared';

import {
  CRUD_FLS_DENIED,
  crudFlsDenials,
  type CrudFlsDenial,
} from '../../core/metadata/CrudFlsGuard.js';
import { unseenFieldWay } from '../../modules/dataops/stoppedRun.js';
import { PIPELINE_MASKING_REFUSAL } from './anonymizePipeline.js';

/**
 * What a masking run could not cover, as a refusal hands it to the page, which
 * words it in the interface language.
 */
export interface MaskingGaps {
  /** The fields its template names that their object's describe does not list. */
  fieldsNotFound: Array<{ objectApiName: string; fieldApiName: string }>;
  /** The objects with rows of which it could mask no field at all. */
  objectsNotCovered: string[];
  /** What the user may not edit, `Object.Field`, or the object where it may edit none of it. */
  notWritable?: string[];
}

/** Why a resume is refused for what the user may not edit, as {@link maskingNotCovered} says of a field hidden. */
export function notEditable(denials: readonly CrudFlsDenial[]): MaskingNotCovered {
  const notWritable = denials.flatMap(({ objectApiName, deniedFields }) =>
    deniedFields.length === 0
      ? [objectApiName]
      : deniedFields.map((field) => `${objectApiName}.${field}`),
  );
  return {
    code: CRUD_FLS_DENIED,
    message: crudFlsDenials(denials),
    gaps: { fieldsNotFound: [], objectsNotCovered: [], notWritable },
  };
}

/** Why a masking run is refused before it writes: its code, its English and what it could not cover. */
export interface MaskingNotCovered {
  code: string;
  message: string;
  gaps: MaskingGaps;
}

/** The run asked about. */
export interface MaskingCoverAsked<Work> {
  /** The name of its template. */
  templateName: string;
  /** Whether its rules were drawn from the org by SandForge. */
  automatic: boolean;
  /** The objects it addresses. */
  planned: readonly string[];
  /** Its objects with a rule, counted. */
  work: readonly Work[];
  /** Of a resume, what it carries on: a refusal names its way out. */
  carriesOn?: 'run' | 'set';
  /** How a run that masks every record again is named, and how a set is given up. */
  apply: string;
  abandon: string;
}

/**
 * Why a masking run would leave values it was asked to mask, or undefined
 * when it masks every field its template names on the rows it reads: no rule
 * of the template names an object of the run; a field it names is not one
 * the object's describe lists — the org has none, or field-level security
 * hides it from the user SandForge connects as, which a describe does not
 * tell apart; or an object with rows has rules that mask none of its fields.
 * An object with no row holds nothing to mask, and is not described.
 *
 * The page's run went on and masked the rest, ending partial: a person who
 * saw the masked fields took the org for anonymized, with every birthdate
 * still in it, and a command line ended 0 on it. Whether a page is watching
 * changes nothing: a run masks all it was asked to, or nothing.
 *
 * @param fieldsOf - What an object's rules mask of its fields, and those the org does not show.
 */
export async function maskingNotCovered<
  Work extends { tally: { objectApiName: string; total: number } },
>(
  asked: MaskingCoverAsked<Work>,
  fieldsOf: (work: Work) => Promise<{ rules: readonly unknown[]; missing: readonly string[] }>,
): Promise<MaskingNotCovered | undefined> {
  const { templateName, planned, work } = asked;
  if (work.length === 0) {
    return {
      code: PIPELINE_MASKING_REFUSAL.masksNothing,
      message:
        `The template "${templateName}" has no rule for ${planned.join(', ')}: the run ` +
        'would mask nothing. Choose an object its rules name, or another template. Nothing ' +
        'was masked.',
      gaps: { fieldsNotFound: [], objectsNotCovered: [...planned] },
    };
  }
  const fieldsNotFound: MaskingGaps['fieldsNotFound'] = [];
  const objectsNotCovered: string[] = [];
  for (const w of work) {
    if (w.tally.total === 0) continue;
    const { objectApiName } = w.tally;
    const { rules, missing } = await fieldsOf(w);
    fieldsNotFound.push(...missing.map((fieldApiName) => ({ objectApiName, fieldApiName })));
    if (rules.length === 0) objectsNotCovered.push(objectApiName);
  }
  const gaps = { fieldsNotFound, objectsNotCovered };
  if (fieldsNotFound.length > 0) {
    const named = fieldsNotFound.map((f) => `${f.objectApiName}.${f.fieldApiName}`).join(', ');
    return {
      code: PIPELINE_MASKING_REFUSAL.fieldsUnseen,
      message:
        `The template "${templateName}" masks ${named}, which the org does not show the ` +
        'user SandForge connects as: it has no such field, or field-level security hides it. ' +
        (objectsNotCovered.length > 0
          ? `No field of ${objectsNotCovered.join(', ')} can be masked. `
          : '') +
        'A run masks every field its template names, or nothing: give that user read and ' +
        `edit access to the field, ${unseenFieldWay(asked)}. Nothing was masked.`,
      gaps,
    };
  }
  // Every field the template names that the org hides was named above, a
  // person account's among them: here it names none of the object's, and
  // no access would change that.
  if (objectsNotCovered.length > 0) {
    return {
      code: PIPELINE_MASKING_REFUSAL.masksNothing,
      message:
        `The template "${templateName}" masks no field of ${objectsNotCovered.join(', ')} ` +
        'in this org: the run would write nothing over its records. Choose an object its ' +
        'rules name, or another template. Nothing was masked.',
      gaps,
    };
  }
  return undefined;
}

/**
 * Of what a resume does object by object, the objects it writes records of:
 * the only ones whose fields the org is asked about, as its run asks.
 */
export function writtenByResume(objects: readonly MaskingResumeObject[]): string[] {
  return objects
    .filter((o) => {
      const again = o.toReadBack + o.toRetry + (o.putBack ?? 0);
      return again > 0 || (!o.done && o.toRead !== 0);
    })
    .map((o) => o.objectApiName);
}
