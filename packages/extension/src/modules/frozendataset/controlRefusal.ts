/**
 * What an extraction says when its control refuses the dataset: that nothing
 * was written, and what lets it through. A value left in a text `redact` keeps
 * is no other rule's to take out: the refusal sent back to the rules file
 * without saying that one of them leaves the text out.
 */

import type { NonReidentificationReport } from './NonReidentificationControl.js';
import { resolveGenerator, type PseudonymRulesFile } from './rulesFile.js';

/** The most fields it names. */
const FIELDS_NAMED = 10;

/** @param rules - The rules the dataset was written by. */
export function controlRefusalOf(
  { checks }: Pick<NonReidentificationReport, 'checks'>,
  rules: PseudonymRulesFile,
): string {
  const texts = new Set(
    checks.flatMap(({ violations }) =>
      violations.flatMap(({ objectApiName, field }) =>
        field !== undefined && resolveGenerator(rules, objectApiName, field) === 'redact'
          ? [`${objectApiName}.${field}`]
          : [],
      ),
    ),
  );
  const named = [...texts].slice(0, FIELDS_NAMED).join(', ');
  const others = texts.size > FIELDS_NAMED ? ` and ${texts.size - FIELDS_NAMED} more` : '';
  return (
    'Non-reidentification control FAILED — nothing was written. Fix the rules file ' +
    'and re-run the extraction (see frozen:control:result for the failing checks).' +
    (texts.size > 0
      ? ` Something of a person or of a record stayed in the texts redact keeps of ${named}${others}: ` +
        'give such a field the generator "clear" in the rules file, which leaves its text out of ' +
        'the dataset, and extract again.'
      : '')
  );
}
