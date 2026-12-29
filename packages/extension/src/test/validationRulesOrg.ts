/**
 * The validation rules of a target org as its Tooling API gives them: the
 * active rules of an object in one query, without their formula, then the
 * metadata of one rule a query, as the platform has it. And the refusal of a
 * row by one of them, as a save answers it. A column no org has is refused as
 * an org refuses it (`realReads.ts`).
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import type { FieldOfARefusal, RefusalReads } from '../modules/forge/stages/refusalReads.js';
import { parseSoql, selectFrom, type SoqlRow } from './memorySoql.js';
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

/**
 * A rule's message as an org gives it in a refusal, by REST and by the Bulk API
 * alike: `"`, `&`, `<` and `>` as entities, an apostrophe and a line break as
 * they are. Read on a real org, whose Tooling API gives the same message as its
 * author wrote it.
 */
export function asARefusalSaysIt(message: string): string {
  return message
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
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

  /** Every query of its records, in order. */
  readonly askedRecords: string[] = [];

  constructor(private readonly rules: readonly OrgRule[]) {}

  /** What a refusal by `message` answers, in the org's words: on `fields`, or at the top of the page. */
  static refusal(message: string, fields: readonly string[] = []): RuleRefusal {
    return {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: asARefusalSaysIt(message),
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

  /**
   * What the org answers of a refusal: its rules, the fields of an object as
   * its describe gives them — unless told, the custom ones its rules read, none
   * of them a formula — and its records, by object.
   */
  reads({
    fields = this.customFieldsRead(),
    rows = {},
  }: {
    fields?: readonly FieldOfARefusal[];
    rows?: Readonly<Record<string, readonly SoqlRow[]>>;
  } = {}): RefusalReads {
    return {
      tooling: this.tooling,
      describe: async () => fields,
      records: async (soql) => {
        this.askedRecords.push(soql);
        const refused = readAsTheOrg(soql, {}, { fake: 'validationRules' });
        if (refused) throw refused;
        const statement = parseSoql(soql);
        return selectFrom(rows[statement.object] ?? [], statement);
      },
    };
  }

  private customFieldsRead(): FieldOfARefusal[] {
    const names = this.rules.flatMap(({ formula }) => formula?.match(/\b\w+__c\b/g) ?? []);
    return [...new Set(names)].map((name) => ({ name }));
  }

  private idOf(index: number): string {
    return `03dTGT${String(index + 1).padStart(9, '0')}AAA`;
  }
}
