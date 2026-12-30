/**
 * The fields a seed's template leaves blank: a static rule that holds no
 * value, as the Seed page writes a field nothing was typed in. The field is
 * not sent, and the org gives it its own default, which few fields have. Said
 * of a template read from a file, where nothing shows the empty box.
 */

import type { FieldRule, SeedTemplate } from '@sandforge/shared';

/**
 * Whether a rule gives its field no value: a static one nothing was typed in.
 * The field is not sent, and the org gives it its own default, which it does
 * only for a field the request leaves out: sent empty, it stayed empty.
 */
export function leftToTheOrg(rule: FieldRule): boolean {
  const { staticValue } = rule.config;
  return rule.ruleType === 'static' && (staticValue === undefined || staticValue === '');
}

/** The fields the template leaves blank, by object. */
function blankByObject(
  template: Pick<SeedTemplate, 'objects'>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const blankOf = new Map<string, Set<string>>();
  for (const { objectApiName, fieldRules, rows } of template.objects) {
    for (const rule of fieldRules) {
      if (!leftToTheOrg(rule)) continue;
      // A row that gives the field its value writes it: the rule is for those that do not.
      if (rows?.every((row) => (row.values[rule.fieldApiName] ?? '') !== '') === true) continue;
      const blank = blankOf.get(objectApiName) ?? new Set<string>();
      blankOf.set(objectApiName, blank.add(rule.fieldApiName));
    }
  }
  return blankOf;
}

/** Each field the template leaves blank, by its object: `Contact.Title`. */
export function blankFieldNames(template: Pick<SeedTemplate, 'objects'>): string[] {
  return [...blankByObject(template)].flatMap(([objectApiName, fields]) =>
    [...fields].map((field) => `${objectApiName}.${field}`),
  );
}

/** One line for each object the template leaves fields of blank. */
export function blankFieldLines(template: Pick<SeedTemplate, 'objects'>): string[] {
  return [...blankByObject(template)].map(
    ([objectApiName, fields]) =>
      `${objectApiName}: ${[...fields].join(', ')} left blank: a static rule with no staticValue ` +
      'sends nothing, and the org gives the field its default value, if it has one',
  );
}
