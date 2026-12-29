/**
 * An erasure in place, and the records the org refuses for the value it writes
 * in one of their fields: sent again with that field written another way, as a
 * masking sends them (`maskedValues.ts`, `maskedContactPoints.ts`). An org
 * takes or refuses a record whole: one identity number held by another record,
 * and the name, the address and the phone of the person stayed with it.
 *
 * A record the org takes only without one of its fields still holds that one:
 * it is answered as refused, with its Id and the field, so that the erasure
 * never says it is done with a person it left something of.
 */

import type { RefusingRules } from '../forge/stages/refusingRules.js';
import type { AnonymizationEngine } from './AnonymizationEngine.js';
import type { DescribedField } from './DataQualityScanner.js';
import type { RuleOnItsField } from './fieldTakes.js';
import { MaskedContactPoints, type UpdateAnswer } from './maskedContactPoints.js';
import { MaskedValues } from './maskedValues.js';
import type { MaskingTally } from './maskingTally.js';
import type { OrgSession } from './RecordRemoval.js';

type Row = Record<string, unknown>;

/** What an erasure writes on one object, as far as another value of it goes. */
export interface ErasedObject {
  /** The object's fields, as its describe gives them. */
  fields: readonly DescribedField[];
  rules: readonly RuleOnItsField[];
  /** The records as they were read. */
  records: readonly Row[];
  /** The object, and the org's validation rules, read when one refuses a record; absent, none is. */
  validation?: { objectApiName: string; rules: RefusingRules };
}

/** The answers of an update, one per row sent. */
function answersOf(answer: unknown): UpdateAnswer[] {
  return (Array.isArray(answer) ? answer : [answer]) as UpdateAnswer[];
}

/**
 * The session an erasure updates one object through: what each update answers
 * is what became of its records once those refused were sent again.
 *
 * @param key - What the made-up numbers and addresses are drawn with.
 * @param halted - Whether the erasure is to make no call more.
 */
export function erasingAnotherWay(
  conn: Pick<OrgSession, 'update'>,
  engine: Pick<AnonymizationEngine, 'madeUpFor'>,
  { fields, rules, records, validation }: ErasedObject,
  key: string,
  halted: () => boolean,
): Pick<OrgSession, 'update'> {
  const originals = new Map(records.map((record) => [record['Id'], record]));
  const refused = new MaskedContactPoints(
    fields,
    new Set(rules.map((rule) => rule.fieldApiName)),
    key,
    undefined,
    validation,
    new MaskedValues(fields, rules, (...of) => engine.madeUpFor(...of)),
  );
  return {
    update: async (objectApiName, sent) => {
      const rows = [...sent];
      const answers = answersOf(await conn.update(objectApiName, sent));
      const tally: Pick<MaskingTally, 'contactPoints' | 'values'> = {};
      await refused.sendAgain(
        rows,
        answers,
        (id) => originals.get(id),
        async (again) => answersOf(await conn.update(objectApiName, again)),
        halted,
        tally,
      );
      return answers.map((answer, index) => {
        const left = leftOut(sent[index], rows[index]);
        return answer?.success && left.length > 0 ? stillHolds(rows[index], left) : answer;
      });
    },
  };
}

/** The fields a row was first sent with that the one the org took goes without. */
function leftOut(first: Row | undefined, last: Row | undefined): string[] {
  return first && last ? Object.keys(first).filter((field) => !(field in last)) : [];
}

/** The answer for a record erased but for `fields`: refused, as it still holds the person's data. */
function stillHolds(row: Row, fields: readonly string[]): UpdateAnswer {
  return {
    success: false,
    errors: [
      {
        message:
          `${String(row['Id'])} still holds its ${fields.join(', ')}: the org took no other ` +
          'value there. The rest of the record is erased. Let the org take an empty value, or ' +
          'another one, in that field, then erase it again, or delete the record.',
      },
    ],
  };
}
