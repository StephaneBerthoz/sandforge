/**
 * The validation rules of a target org as its Tooling API gives them: the
 * active rules of an object in one query, without their formula, then the
 * metadata of one rule a query, as the platform has it. And the refusal of a
 * row by one of them, as a save answers it. A column no org has is refused as
 * an org refuses it (`realReads.ts`).
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { readAsTheOrg } from './realReads.js';

/** A rule of the org. */
export interface OrgRule {
  readonly object: string;
  readonly name: string;
  readonly message: string;
  /** Its error condition; absent, the org keeps it to itself. */
  readonly formula?: string;
  /** The label of the field it shows its error on; absent, the top of the page. */
  readonly shownOn?: string;
  readonly namespace?: string;
}

/** An error of a save, as the platform gives it. */
export interface RuleRefusal {
  readonly statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION';
  readonly message: string;
  readonly fields: string[];
}

export class ValidationRulesOrg {
  /** Every query asked, in order. */
  readonly asked: string[] = [];

  constructor(private readonly rules: readonly OrgRule[]) {}

  /** What a refusal by `message` answers: on `fields`, or at the top of the page. */
  static refusal(message: string, fields: readonly string[] = []): RuleRefusal {
    return {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message,
      fields: [...fields],
    };
  }

  /** The Tooling API's answer to a query. */
  readonly tooling = async (soql: string): Promise<Record<string, unknown>[]> => {
    this.asked.push(soql);
    const refused = readAsTheOrg(soql, {}, { fake: 'validationRules' });
    if (refused) throw refused;
    const byId = /^SELECT Metadata FROM ValidationRule WHERE Id = '([^']+)'$/.exec(soql);
    if (byId) {
      const rule = this.rules.find((_, i) => this.idOf(i) === byId[1]);
      if (!rule) return [];
      return [
        {
          Metadata: rule.formula === undefined ? null : { errorConditionFormula: rule.formula },
        },
      ];
    }
    if (!/\bFROM ValidationRule\b/.test(soql)) return [];
    const objects = new Set(
      [...(/IN \(([^)]*)\)/.exec(soql)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]),
    );
    return this.rules.flatMap((rule, i) =>
      objects.has(rule.object)
        ? [
            {
              Id: this.idOf(i),
              ValidationName: rule.name,
              NamespacePrefix: rule.namespace ?? null,
              ErrorDisplayField: rule.shownOn ?? null,
              ErrorMessage: rule.message,
              EntityDefinition: { QualifiedApiName: rule.object },
            },
          ]
        : [],
    );
  };

  private idOf(index: number): string {
    return `03dTGT${String(index + 1).padStart(9, '0')}AAA`;
  }
}
