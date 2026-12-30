/**
 * What an extraction says when its control refuses the dataset: that nothing
 * was written, and what lets it through. A value left in a text `redact` keeps
 * is no other rule's to take out: the refusal sent back to the rules file
 * without saying that one of them leaves the text out. Each text is named with
 * how many records hold something in it, and nothing of what they hold.
 */

import { personalFieldsFirst } from '@sandforge/shared';
import type { NonReidentificationReport } from './NonReidentificationControl.js';
import { resolveGenerator, type PseudonymRulesFile } from './rulesFile.js';

/** The most fields it names. */
const FIELDS_NAMED = 10;

/** @param rules - The rules the dataset was written by. */
export function controlRefusalOf(
  { checks }: Pick<NonReidentificationReport, 'checks'>,
  rules: PseudonymRulesFile,
): string {
  /** The records something stayed in, by text. */
  const texts = new Map<string, Set<string>>();
  for (const { objectApiName, field, referenceId } of checks.flatMap((each) => each.violations)) {
    if (field === undefined || resolveGenerator(rules, objectApiName, field) !== 'redact') continue;
    const text = `${objectApiName}.${field}`;
    texts.set(text, (texts.get(text) ?? new Set()).add(referenceId));
  }
  const named = personalFieldsFirst([...texts.keys()])
    .slice(0, FIELDS_NAMED)
    .map((text) => {
      const size = texts.get(text)?.size ?? 0;
      return `${text} (${size} ${size === 1 ? 'record' : 'records'})`;
    })
    .join(', ');
  const others = texts.size > FIELDS_NAMED ? ` and ${texts.size - FIELDS_NAMED} more` : '';
  return (
    'Non-reidentification control FAILED — nothing was written. Fix the rules file ' +
    'and re-run the extraction (see frozen:control:result for the failing checks).' +
    (texts.size > 0
      ? ` Something of a person, of a company or of a record stayed in the texts redact keeps of ${named}${others}: ` +
        'give such a field the generator "clear" in the rules file, which leaves its text out of ' +
        'the dataset, and extract again.'
      : '')
  );
}
